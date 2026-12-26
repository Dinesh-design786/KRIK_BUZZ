const email = process.argv[2]?.toLowerCase();
if (!email) throw Error("Supply an existing account email");
const db = new (require("node:sqlite").DatabaseSync)(
  process.env.DB || "match.db",
);
if (
  !db.prepare("UPDATE users SET role='admin' WHERE email=?").run(email).changes
)
  throw Error("Unknown account");
console.log("Admin role assigned");
