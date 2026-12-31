-- Team roles become owner and member; access to work is given per workspace.

ALTER TABLE members MODIFY role ENUM('owner', 'editor', 'viewer', 'member') NOT NULL;
UPDATE members SET role = 'member' WHERE role <> 'owner';
ALTER TABLE members MODIFY role ENUM('owner', 'member') NOT NULL;

CREATE TABLE workspaces (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    team_id BIGINT UNSIGNED NOT NULL,
    -- Unique in its team, ignoring case. This collation also tells emoji apart.
    name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_520_ci NOT NULL,
    UNIQUE (team_id, name),
    UNIQUE (id, team_id),
    FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- The team is repeated so that both keys hold: the workspace is that team's, and the person is
-- its member. Leaving the team removes the access.
CREATE TABLE workspace_members (
    workspace_id BIGINT UNSIGNED NOT NULL,
    team_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    role ENUM('editor', 'viewer') NOT NULL,
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id, team_id) REFERENCES workspaces (id, team_id) ON DELETE CASCADE,
    FOREIGN KEY (team_id, user_id) REFERENCES members (team_id, user_id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;
