//! Teams, their members and roles, and the `team` commands run on the server.

use std::str::FromStr;

use axum::http::StatusCode;
use sqlx::{MySql, MySqlPool, Transaction};

use crate::accounts::user_id;
use crate::error::ApiError;

pub const USAGE: &str = "usage: play-request-server team create <name> <owner-email>
       play-request-server team add <team-id> <email> <owner|editor|viewer>
       play-request-server team remove <team-id> <email>
       play-request-server team list";

/// What a member may do in a team.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Owner,
    Editor,
    Viewer,
}

impl Role {
    /// As the database and the command line spell it.
    fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Editor => "editor",
            Self::Viewer => "viewer",
        }
    }
}

impl FromStr for Role {
    type Err = ApiError;

    fn from_str(role: &str) -> Result<Self, ApiError> {
        [Self::Owner, Self::Editor, Self::Viewer]
            .into_iter()
            .find(|known| known.as_str() == role)
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "A role is owner, editor or viewer.",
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

async fn put_member(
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
