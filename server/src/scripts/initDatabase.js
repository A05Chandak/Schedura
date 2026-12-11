import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

dotenv.config();

const useTls = /^(1|true|required)$/i.test(process.env.DB_SSL || "");

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const rootDir = path.resolve(currentDir, "../..");
const sqlDir = path.join(rootDir, "sql");

const connectionOptions = {
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || process.env.MYSQL_USER || "root",
  password: process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD || "",
  ssl: useTls ? { minVersion: "TLSv1.2", rejectUnauthorized: true } : undefined,
  multipleStatements: true
};

const connectWithRetry = async () => {
  const attempts = Number(process.env.DB_INIT_ATTEMPTS || 30);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await mysql.createConnection(connectionOptions);
    } catch (error) {
      if (attempt === attempts) throw error;
      console.log(`Database is not ready (attempt ${attempt}/${attempts}); retrying in 2 seconds.`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new Error("Database initialization exhausted all connection attempts.");
};

const connection = await connectWithRetry();

try {
  const dbName = process.env.DB_NAME || process.env.MYSQL_DATABASE || "calendly_clone";
  const schema = await fs.readFile(path.join(sqlDir, "schema.sql"), "utf8");
  const seed = await fs.readFile(path.join(sqlDir, "seed.sql"), "utf8");

  await connection.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``);
  await connection.query(`USE \`${dbName}\``);
  await connection.query(schema);
  await connection.query(seed);
  console.log(`Database ${dbName} initialized successfully.`);
} finally {
  await connection.end();
}
