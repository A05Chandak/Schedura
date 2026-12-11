import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { getConnection } from "../config/db.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.resolve(currentDir, "../../sql/migrations");
const connection = await getConnection();

try {
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(255) PRIMARY KEY,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);

  const files = (await fs.readdir(migrationDir)).filter((name) => name.endsWith(".sql")).sort();

  for (const name of files) {
    const [existing] = await connection.execute("SELECT name FROM schema_migrations WHERE name = ?", [name]);
    if (existing.length > 0) continue;

    const sql = await fs.readFile(path.join(migrationDir, name), "utf8");
    await connection.beginTransaction();
    try {
      await connection.query(sql);
      await connection.execute("INSERT INTO schema_migrations (name) VALUES (?)", [name]);
      await connection.commit();
      console.log(`Applied migration ${name}`);
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  }
} finally {
  connection.release();
}
