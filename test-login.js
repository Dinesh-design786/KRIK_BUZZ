const { randomBytes } = require("node:crypto");
async function createFan() {
  const email = "fan-" + randomBytes(6).toString("hex") + "@example.test";
  const password = randomBytes(18).toString("base64url");
  for (const action of ["signup", "login"]) {
    const response = await fetch(
      "http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/auth/" + action,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Test fan", email, password }),
      },
    );
    if (!response.ok || (await response.json()).user.role !== "fan")
      throw Error(action + " failed");
  }
  console.log(
    "Local test fan only. Keep credentials private.",
    email,
    password,
  );
}
createFan();
