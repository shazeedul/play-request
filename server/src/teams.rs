//! Teams, their members and roles, their routes, and the `team` commands run on the server.
//! Every change locks the team's row first, and then checks who is asking.

use std::str::FromStr;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::{MySql, MySqlPool, Transaction};

use crate::AppState;
use crate::accounts::{normalize_email, user_id};
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::sessions::User;

pub const USAGE: &str = "usage: play-request-server team create <name> <owner-email>
       play-request-server team add <team-id> <email> <owner|member>
       play-request-server team remove <team-id> <email>
       play-request-server team list";

/// What a member may do in a team.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Owner,
    Member,
}

impl Role {
    /// As the database and the command line spell it.
    fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Member => "member",
        }
    }
}

impl FromStr for Role {
    type Err = ApiError;

    fn from_str(role: &str) -> Result<Self, ApiError> {
        [Self::Owner, Self::Member]
            .into_iter()
            .find(|known| known.as_str() == role)
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "A role is owner or member.",
                )
            })
    }
}

/// What a member of a workspace may do in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceRole {
    Editor,
    Viewer,
}

impl WorkspaceRole {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Editor => "editor",
            Self::Viewer => "viewer",
        }
    }
}

impl FromStr for WorkspaceRole {
    type Err = ApiError;

    fn from_str(role: &str) -> Result<Self, ApiError> {
        [Self::Editor, Self::Viewer]
            .into_iter()
            .find(|known| known.as_str() == role)
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "A role is editor or viewer.",
                )
            })
    }
}

/// Creates a team with its first owner, and returns its number.
pub async fn create(db: &MySqlPool, name: &str, owner_email: &str) -> Result<u64, ApiError> {
    let name = name.trim();
    // A control character would break the lines of `team list`.
    if name.is_empty() || name.chars().count() > 255 || name.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Use a team name of 1 to 255 characters.",
        ));
    }
    let owner = user_id(db, owner_email).await?;
    insert(db, name, owner).await
}

async fn insert(db: &MySqlPool, name: &str, owner: u64) -> Result<u64, ApiError> {
    let mut tx = db.begin().await?;
    let team = sqlx::query("INSERT INTO teams (name) VALUES (?)")
        .bind(name)
        .execute(&mut *tx)
        .await?
        .last_insert_id();
    put_member(&mut tx, team, owner, Role::Owner).await?;
    tx.commit().await?;
    Ok(team)
}

/// Adds a member to a team, or changes the role of one.
pub async fn set_member(
    db: &MySqlPool,
    team: u64,
    email: &str,
    role: Role,
) -> Result<(), ApiError> {
    let user = user_id(db, email).await?;
    let mut tx = db.begin().await?;
    let personal = open_team(&mut tx, team).await?;
    if personal.is_some_and(|owner| owner != user) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "A personal team takes no other members.",
        ));
    }
    if role != Role::Owner {
        keep_an_owner(&mut tx, team, user).await?;
    }
    put_member(&mut tx, team, user, role).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn remove_member(db: &MySqlPool, team: u64, email: &str) -> Result<(), ApiError> {
    let user = user_id(db, email).await?;
    let mut tx = db.begin().await?;
    open_team(&mut tx, team).await?;
    keep_an_owner(&mut tx, team, user).await?;
    let removed = sqlx::query("DELETE FROM members WHERE team_id = ? AND user_id = ?")
        .bind(team)
        .bind(user)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if removed == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "This person is not in the team.",
        ));
    }
    tx.commit().await?;
    Ok(())
}

/// What the user is in the team, or `None` for one who is not in it.
pub async fn role_of(db: &MySqlPool, team: u64, user: u64) -> Result<Option<Role>, ApiError> {
    let role: Option<String> = sqlx::query_scalar(
        "SELECT CAST(role AS CHAR) FROM members WHERE team_id = ? AND user_id = ?",
    )
    .bind(team)
    .bind(user)
    .fetch_optional(db)
    .await?;
    role.map(|role| role.parse()).transpose()
}

/// Returns whose personal team it is, if anyone's. The team stays locked until the transaction
/// ends, so two changes to its members cannot both count the same owners. It is the
/// transaction's first read: what is read after it includes what the change before it wrote.
async fn open_team(tx: &mut Transaction<'_, MySql>, team: u64) -> Result<Option<u64>, ApiError> {
    sqlx::query_scalar("SELECT personal_user_id FROM teams WHERE id = ? FOR UPDATE")
        .bind(team)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(no_team)
}

/// Refuses to let the only owner of a team stop being one.
async fn keep_an_owner(
    tx: &mut Transaction<'_, MySql>,
    team: u64,
    user: u64,
) -> Result<(), ApiError> {
    let owners: Vec<u64> =
        sqlx::query_scalar("SELECT user_id FROM members WHERE team_id = ? AND role = 'owner'")
            .bind(team)
            .fetch_all(&mut **tx)
            .await?;
    if owners == [user] {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "A team needs an owner.",
        ));
    }
    Ok(())
}

pub(crate) async fn put_member(
    tx: &mut Transaction<'_, MySql>,
    team: u64,
    user: u64,
    role: Role,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO members (team_id, user_id, role) VALUES (?, ?, ?) \
         ON DUPLICATE KEY UPDATE role = ?",
    )
    .bind(team)
    .bind(user)
    .bind(role.as_str())
    .bind(role.as_str())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct Name {
    name: String,
}

impl Name {
    /// The name of a team or a workspace, as it is stored.
    pub(crate) fn trimmed(&self) -> Result<&str, ApiError> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Use a name of 1 to 100 characters.",
            ));
        }
        Ok(name)
    }
}

/// Who to add, or whose role to change.
#[derive(Deserialize)]
pub(crate) struct Invite {
    pub(crate) email: String,
    pub(crate) role: String,
}

#[derive(Serialize)]
pub(crate) struct Created {
    pub(crate) id: u64,
}

/// What the caller is in the team. A team they are not in, or a personal one, is not there for
/// them.
async fn seen_role(
    tx: &mut Transaction<'_, MySql>,
    team: u64,
    user: u64,
) -> Result<Role, ApiError> {
    let role: Option<String> = sqlx::query_scalar(
        "SELECT CAST(m.role AS CHAR) FROM members m JOIN teams t ON t.id = m.team_id \
         WHERE m.team_id = ? AND m.user_id = ? AND t.personal_user_id IS NULL",
    )
    .bind(team)
    .bind(user)
    .fetch_optional(&mut **tx)
    .await?;
    role.ok_or_else(not_found)?.parse()
}

/// Starts a change to a team: locks it, so that what is checked stays true until the change is
/// made, and returns what the caller is in it.
pub(crate) async fn change(
    db: &MySqlPool,
    team: u64,
    user: u64,
) -> Result<(Transaction<'static, MySql>, Role), ApiError> {
    let mut tx = db.begin().await?;
    // The transaction's first read, as in `open_team`.
    sqlx::query("SELECT id FROM teams WHERE id = ? FOR UPDATE")
        .bind(team)
        .fetch_optional(&mut *tx)
        .await?;
    let role = seen_role(&mut tx, team, user).await?;
    Ok((tx, role))
}

pub(crate) fn owner_only(role: Role) -> Result<(), ApiError> {
    match role {
        Role::Owner => Ok(()),
        Role::Member => Err(forbidden()),
    }
}

/// The account to add to a team or a workspace.
pub(crate) async fn invitee(tx: &mut Transaction<'_, MySql>, email: &str) -> Result<u64, ApiError> {
    let account: Option<(u64, bool)> =
        sqlx::query_as("SELECT id, disabled FROM users WHERE email = ?")
            .bind(normalize_email(email)?)
            .fetch_optional(&mut **tx)
            .await?;
    let refused = |message| Err(ApiError::new(StatusCode::NOT_FOUND, message));
    match account {
        Some((id, false)) => Ok(id),
        Some((_, true)) => refused("That account is disabled. Ask an admin to enable it."),
        None => refused("No account has that email. Ask an admin to invite them."),
    }
}

pub(crate) fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Not found.")
}

pub(crate) fn forbidden() -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, "You are not allowed to do that.")
}

/// `POST /api/teams`: whoever is signed in makes a team, and owns it.
pub(crate) async fn create_team(
    user: User,
    State(state): State<AppState>,
    ApiJson(body): ApiJson<Name>,
) -> Result<(StatusCode, Json<Created>), ApiError> {
    let id = insert(&state.db, body.trimmed()?, user.id).await?;
    Ok((StatusCode::CREATED, Json(Created { id })))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Member {
    user_id: u64,
    email: String,
    role: String,
}

#[derive(Serialize)]
pub(crate) struct Workspace {
    id: u64,
    name: String,
    role: String,
    members: Vec<Member>,
}

#[derive(Serialize)]
pub(crate) struct Team {
    id: u64,
    name: String,
    role: &'static str,
    members: Vec<Member>,
    workspaces: Vec<Workspace>,
}

/// `GET /api/teams/{id}`: an owner sees all of the team. A member sees their own workspaces,
/// the owners, themselves and the people in those workspaces.
pub(crate) async fn read_team(
    user: User,
    State(state): State<AppState>,
    ApiPath(team): ApiPath<u64>,
) -> Result<Json<Team>, ApiError> {
    // One transaction, so all of the answer is from the same moment.
    let mut tx = state.db.begin().await?;
    let role = seen_role(&mut tx, team, user.id).await?;
    let owner = role == Role::Owner;

    let name = sqlx::query_scalar("SELECT name FROM teams WHERE id = ?")
        .bind(team)
        .fetch_one(&mut *tx)
        .await?;
    let members = sqlx::query_as(
        "SELECT u.id AS user_id, u.email, CAST(m.role AS CHAR) AS role \
         FROM members m JOIN users u ON u.id = m.user_id \
         WHERE m.team_id = ? AND (? OR m.role = 'owner' OR m.user_id = ? OR m.user_id IN ( \
             SELECT other.user_id FROM workspace_members mine \
             JOIN workspace_members other ON other.workspace_id = mine.workspace_id \
             WHERE mine.team_id = ? AND mine.user_id = ?)) \
         ORDER BY u.email",
    )
    .bind(team)
    .bind(owner)
    .bind(user.id)
    .bind(team)
    .bind(user.id)
    .fetch_all(&mut *tx)
    .await?;
    let seen: Vec<(u64, String, Option<String>)> = sqlx::query_as(
        "SELECT w.id, w.name, CAST(mine.role AS CHAR) FROM workspaces w \
         LEFT JOIN workspace_members mine ON mine.workspace_id = w.id AND mine.user_id = ? \
         WHERE w.team_id = ? AND (? OR mine.user_id IS NOT NULL) ORDER BY w.name, w.id",
    )
    .bind(user.id)
    .bind(team)
    .bind(owner)
    .fetch_all(&mut *tx)
    .await?;

    let mut workspaces = Vec::with_capacity(seen.len());
    for (id, name, own) in seen {
        let members = sqlx::query_as(
            "SELECT u.id AS user_id, u.email, CAST(w.role AS CHAR) AS role \
             FROM workspace_members w JOIN users u ON u.id = w.user_id \
             WHERE w.workspace_id = ? ORDER BY u.email",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        // An owner may edit every workspace, whether or not they were put in it.
        let role = match own {
            Some(role) if !owner => role,
            _ => WorkspaceRole::Editor.as_str().into(),
        };
        workspaces.push(Workspace {
            id,
            name,
            role,
            members,
        });
    }
    tx.commit().await?;

    Ok(Json(Team {
        id: team,
        name,
        role: role.as_str(),
        members,
        workspaces,
    }))
}

/// `PATCH /api/teams/{id}`
pub(crate) async fn rename_team(
    user: User,
    State(state): State<AppState>,
    ApiPath(team): ApiPath<u64>,
    ApiJson(body): ApiJson<Name>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, role) = change(&state.db, team, user.id).await?;
    owner_only(role)?;
    sqlx::query("UPDATE teams SET name = ? WHERE id = ?")
        .bind(body.trimmed()?)
        .bind(team)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/teams/{id}`: its members and workspaces go with it.
pub(crate) async fn delete_team(
    user: User,
    State(state): State<AppState>,
    ApiPath(team): ApiPath<u64>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, role) = change(&state.db, team, user.id).await?;
    owner_only(role)?;
    sqlx::query("DELETE FROM teams WHERE id = ?")
        .bind(team)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PUT /api/teams/{id}/members`: adds a member, or changes the role of one.
pub(crate) async fn put_team_member(
    user: User,
    State(state): State<AppState>,
    ApiPath(team): ApiPath<u64>,
    ApiJson(body): ApiJson<Invite>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, role) = change(&state.db, team, user.id).await?;
    owner_only(role)?;
    let new_role: Role = body.role.parse()?;
    let added = invitee(&mut tx, &body.email).await?;
    if new_role != Role::Owner {
        keep_an_owner(&mut tx, team, added).await?;
    }
    put_member(&mut tx, team, added, new_role).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/teams/{id}/members/{userId}`: an owner removes anyone, and anyone leaves.
pub(crate) async fn remove_team_member(
    user: User,
    State(state): State<AppState>,
    ApiPath((team, leaving)): ApiPath<(u64, u64)>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, role) = change(&state.db, team, user.id).await?;
    if leaving != user.id {
        owner_only(role)?;
    }
    keep_an_owner(&mut tx, team, leaving).await?;
    let removed = sqlx::query("DELETE FROM members WHERE team_id = ? AND user_id = ?")
        .bind(team)
        .bind(leaving)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if removed == 0 {
        return Err(not_found());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// One `team` command, read from the command line.
pub enum Command {
    Create {
        name: String,
        owner: String,
    },
    Add {
        team: u64,
        email: String,
        role: Role,
    },
    Remove {
        team: u64,
        email: String,
    },
    List,
}

impl Command {
    /// Reads the arguments after `team`. What is wrong with them is said before any database work.
    pub fn parse(args: &[String]) -> Result<Self, ApiError> {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(match args[..] {
            ["create", name, owner] => Self::Create {
                name: name.into(),
                owner: owner.into(),
            },
            ["add", team, email, role] => Self::Add {
                team: team.parse().map_err(|_| no_team())?,
                email: email.into(),
                role: role.parse()?,
            },
            ["remove", team, email] => Self::Remove {
                team: team.parse().map_err(|_| no_team())?,
                email: email.into(),
            },
            ["list"] => Self::List,
            _ => return Err(ApiError::new(StatusCode::BAD_REQUEST, USAGE)),
        })
    }

    /// Runs the command, and returns what to print; some print nothing.
    pub async fn run(self, db: &MySqlPool) -> Result<String, ApiError> {
        match self {
            Self::Create { name, owner } => {
                return Ok(create(db, &name, &owner).await?.to_string());
            }
            Self::Add { team, email, role } => set_member(db, team, &email, role).await?,
            Self::Remove { team, email } => remove_member(db, team, &email).await?,
            Self::List => return list(db).await,
        }
        Ok(String::new())
    }
}

/// One line for each team: its number, a tab and its name. A personal team also names whose.
async fn list(db: &MySqlPool) -> Result<String, ApiError> {
    let teams: Vec<(u64, String, Option<String>)> = sqlx::query_as(
        "SELECT t.id, t.name, u.email FROM teams t \
         LEFT JOIN users u ON u.id = t.personal_user_id ORDER BY t.id",
    )
    .fetch_all(db)
    .await?;
    let lines: Vec<String> = teams
        .into_iter()
        .map(|(id, name, personal)| match personal {
            Some(email) => format!("{id}\t{name} ({email})"),
            None => format!("{id}\t{name}"),
        })
        .collect();
    Ok(lines.join("\n"))
}

fn no_team() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "No team has this number.")
}
