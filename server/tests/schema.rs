use sqlx::MySqlPool;

#[sqlx::test]
async fn emails_differing_by_accent_or_hidden_characters_are_separate(db: MySqlPool) {
    let emails = ["jose@x.test", "josé@x.test", "jose\u{200b}@x.test"];
    for email in emails {
        sqlx::query("INSERT INTO users (email) VALUES (?)")
            .bind(email)
            .execute(&db)
            .await
            .unwrap();
    }

    let stored: Vec<String> = sqlx::query_scalar("SELECT email FROM users ORDER BY id")
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!(stored, emails);
}
