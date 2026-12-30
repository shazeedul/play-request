fn main() {
    // `sqlx::migrate!` builds the migrations in: rebuild when one is added or changed.
    println!("cargo:rerun-if-changed=migrations");
}
