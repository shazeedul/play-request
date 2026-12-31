//! Workspaces and who is in each. Only the owners of its team change one. A member of the team
//! who was not put in a workspace is told nothing about it.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use sqlx::{MySql, MySqlPool, Transaction};

use crate::AppState;
use crate::error::{ApiError, ApiJson, ApiPath};
use crate::sessions::User;
use crate::teams::{
    Created, Invite, Name, Role, WorkspaceRole, change, invitee, not_found, owner_only, put_member,
};

/// `POST /api/teams/{id}/workspaces`
pub(crate) async fn create(
    user: User,
    State(state): State<AppState>,
    ApiPath(team): ApiPath<u64>,
    ApiJson(body): ApiJson<Name>,
) -> Result<(StatusCode, Json<Created>), ApiError> {
    let (mut tx, role) = change(&state.db, team, user.id).await?;
    owner_only(role)?;
    let id = sqlx::query("INSERT INTO workspaces (team_id, name) VALUES (?, ?)")
        .bind(team)
        .bind(body.trimmed()?)
        .execute(&mut *tx)
        .await
        .map_err(name_taken)?
        .last_insert_id();
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Created { id })))
}

/// `PATCH /api/workspaces/{id}`
pub(crate) async fn rename(
    user: User,
    State(state): State<AppState>,
    ApiPath(workspace): ApiPath<u64>,
    ApiJson(body): ApiJson<Name>,
) -> Result<StatusCode, ApiError> {
    let mut open = open(&state.db, workspace, user.id).await?;
    owner_only(open.role)?;
    sqlx::query("UPDATE workspaces SET name = ? WHERE id = ?")
        .bind(body.trimmed()?)
        .bind(workspace)
        .execute(&mut *open.tx)
        .await
        .map_err(name_taken)?;
    open.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/workspaces/{id}`
pub(crate) async fn delete(
    user: User,
    State(state): State<AppState>,
    ApiPath(workspace): ApiPath<u64>,
) -> Result<StatusCode, ApiError> {
    let mut open = open(&state.db, workspace, user.id).await?;
    owner_only(open.role)?;
    sqlx::query("DELETE FROM workspaces WHERE id = ?")
        .bind(workspace)
        .execute(&mut *open.tx)
        .await?;
    open.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PUT /api/workspaces/{id}/members`: adds a person, or changes what they may do here. One who
/// is not in the team joins it as a member.
pub(crate) async fn put_workspace_member(
    user: User,
    State(state): State<AppState>,
    ApiPath(workspace): ApiPath<u64>,
    ApiJson(body): ApiJson<Invite>,
) -> Result<StatusCode, ApiError> {
    let mut open = open(&state.db, workspace, user.id).await?;
    owner_only(open.role)?;
    let role: WorkspaceRole = body.role.parse()?;
    let added = invitee(&mut open.tx, &body.email).await?;
    // Only one who is new to the team: an owner is never made a member by this.
    let in_team: Option<u64> =
        sqlx::query_scalar("SELECT user_id FROM members WHERE team_id = ? AND user_id = ?")
            .bind(open.team)
            .bind(added)
            .fetch_optional(&mut *open.tx)
            .await?;
    if in_team.is_none() {
        put_member(&mut open.tx, open.team, added, Role::Member).await?;
    }
    sqlx::query(
        "INSERT INTO workspace_members (workspace_id, team_id, user_id, role) \
         VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE role = ?",
    )
    .bind(workspace)
    .bind(open.team)
    .bind(added)
    .bind(role.as_str())
    .bind(role.as_str())
    .execute(&mut *open.tx)
    .await?;
    open.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/workspaces/{id}/members/{userId}`: an owner removes anyone, and anyone leaves.
pub(crate) async fn remove_workspace_member(
    user: User,
    State(state): State<AppState>,
    ApiPath((workspace, leaving)): ApiPath<(u64, u64)>,
) -> Result<StatusCode, ApiError> {
    let mut open = open(&state.db, workspace, user.id).await?;
    if leaving != user.id {
        owner_only(open.role)?;
    }
    let removed =
        sqlx::query("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
            .bind(workspace)
            .bind(leaving)
            .execute(&mut *open.tx)
            .await?
            .rows_affected();
    if removed == 0 {
        return Err(not_found());
    }
    open.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A change to a workspace the caller sees, with its team locked.
struct Open {
    tx: Transaction<'static, MySql>,
    team: u64,
    /// What the caller is in the team.
    role: Role,
}

/// An owner of its team sees a workspace, and so do the people in it. For everyone else it
/// answers like one that does not exist.
async fn open(db: &MySqlPool, workspace: u64, user: u64) -> Result<Open, ApiError> {
    // A workspace never changes team, so this may be read before the team is locked.
    let team: u64 = sqlx::query_scalar("SELECT team_id FROM workspaces WHERE id = ?")
        .bind(workspace)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)?;
    let (mut tx, role) = change(db, team, user).await?;
    let (exists, inside): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id = ?), \
         EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?)",
    )
    .bind(workspace)
    .bind(workspace)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if !exists || (role != Role::Owner && !inside) {
        return Err(not_found());
    }
    Ok(Open { tx, team, role })
}

fn name_taken(error: sqlx::Error) -> ApiError {
    match error.as_database_error() {
        Some(cause) if cause.is_unique_violation() => {
            ApiError::new(StatusCode::CONFLICT, "That name is already used.")
        }
        _ => error.into(),
    }
}
