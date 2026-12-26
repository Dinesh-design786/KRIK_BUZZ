const test = require("node:test"),
  assert = require("node:assert/strict");
const { deliver, points } = require("./game");
test("legal balls, wides, wicket, innings rollover and scoring", () => {
  let b;
  for (const x of [1, 2, "Wd", 4, 0, "W", 6]) b = deliver(b, x);
  assert.deepEqual(
    [b.overs, b.runs, b.runRate, b.wickets, b.overRuns],
    ["1.0", 14, 14, 1, 14],
  );
  assert.equal(deliver(b, 2).overRuns, 2);
  for (let i = 0; i < 9; i++) b = deliver(b, "W");
  assert.equal(deliver(b, 1).target, 15);
  assert.deepEqual(
    [5, 6, 10, 11].map((r) => points(r, "0-5")),
    [10, 3, 3, 0],
  );
});
test(
  "contract, replay and 50 simultaneous fans",
  { timeout: 20000 },
  async (t) => {
    const proc = require("node:child_process").spawn(
      process.execPath,
      ["server.js"],
      {
        env: { ...process.env, PORT: "0", DB: ":memory:", AI_KEY: "" },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const clients = [];
    t.after(() => {
      for (const c of clients) c.terminate();
      proc.kill();
    });
    const port = await new Promise((resolve) =>
      proc.stdout.once("data", (d) =>
        resolve(Number(String(d).split(" ").at(-1))),
      ),
    );
    const host = "127.0.0.1:" + port;
    let token = "";
    async function api(path, data, status = 200) {
      const res = await fetch(
        "http://" +
          host +
          "/api/" +
          (path.startsWith("/") ? "matches/demo" + path : path),
        {
          method: data ? "POST" : "GET",
          body: JSON.stringify(data),
          headers: { Authorization: "Bearer " + token },
        },
      );
      const json = await res.json();
      assert.equal(res.status, status, JSON.stringify(json).slice(0, 120));
      return json;
    }
    assert.equal((await api("health")).status, "ok");
    const creds = {
      name: "Fan",
      email: "test@example.com",
      password: "password1",
      role: "admin",
    };
    assert.equal((await api("auth/signup", creds)).user.role, "fan");
    token = (await api("auth/login", creds)).token;
    await api("/simulate", {}, 403);
    const b = (await api("matches")).matches[0];
    const pick = {
      innings: b.innings + Number(b.end),
      over: b.end ? 1 : b.over + 1,
      bucket: "6-10",
    };
    await api("/predictions", pick);
    await api("/predictions", pick, 409);
    await api(
      "/predictions",
      { ...pick, over: b.over, innings: b.innings },
      409,
    );
    await api("/chat", { text: "idiot" }, 422);
    for (let i = 0; i < 4; i++) await api("/chat", { text: "Hi" });
    await api("/chat", { text: "Hi" }, 429);
    assert.match(
      (await api("/ask", { question: "who is the top scorer?" })).answer,
      /runs/,
    );
    assert.match(
      (await api("/ask", { question: "who wins tomorrow?" })).answer,
      /can't/,
    );
    const seq = b.seq;
    assert.deepEqual(
      (await api("/balls?since=" + (seq - 2))).balls
        .slice(0, 2)
        .map((x) => x.seq),
      [seq - 1, seq],
    );
    const WS = require("ws");
    const delays = await Promise.all(
      Array.from(
        { length: 50 },
        () =>
          new Promise((resolve, reject) => {
            const c = new WS(
              "ws://" + host + "/ws?matchId=demo&since=" + (seq - 2),
            );
            clients.push(c);
            let n = seq - 2;
            c.on("error", reject);
            c.on("message", (raw) => {
              const m = JSON.parse(raw);
              if (m.type !== "ball") return;
              if (m.seq !== ++n) reject(Error("sequence gap"));
              if (n === seq + 2) resolve(Date.now() - m.time);
            });
          }),
      ),
    );
    console.log("Worst final ball latency (ms)", Math.max(...delays));
    assert.ok(Math.max(...delays) < 1000);
  },
);
