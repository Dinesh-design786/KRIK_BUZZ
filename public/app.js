const $ = (id) => document.getElementById(id),
  base = "/api/matches/demo/";
let session = JSON.parse(localStorage.session || "null"),
  balls = JSON.parse(localStorage.balls || "[]"),
  picks = [],
  messages = [],
  timer,
  online = false;
const dialog = document.querySelector("dialog");
function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("notice").hidden = true), 4000);
}
function account() {
  $("auth").textContent = session ? "Sign out" : "Sign in";
  if (session) localStorage.session = JSON.stringify(session);
  else {
    localStorage.removeItem("session");
    picks = [];
  }
}
account();
$("auth").onclick = () => {
  if (session) {
    session = null;
    account();
    render();
  } else dialog.showModal();
};
$("close").onclick = () => dialog.close();
$("toggle").onclick = () => {
  const signup = $("nickname").hidden;
  $("nickname").hidden = !signup;
  $("nickname").required = signup;
  $("title").textContent = $("submit").textContent = signup
    ? "Create account"
    : "Sign in";
  $("toggle").textContent = signup ? "Sign in" : "Create account";
  $("issue").textContent = "";
};
async function api(path, data) {
  const res = await fetch(path.startsWith("/") ? path : base + path, {
    method: data ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (session?.token || ""),
    },
    body: JSON.stringify(data),
  });
  const value = await res.json();
  if (res.status === 401 && !path.startsWith("/")) {
    session = null;
    account();
    dialog.showModal();
  }
  if (!res.ok) throw Error(value.error);
  return value;
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  try {
    session = await api(
      "/api/auth/" + ($("nickname").hidden ? "login" : "signup"),
      {
        name: $("nickname").value,
        email: $("email").value,
        password: $("password").value,
      },
    );
    account();
    dialog.close();
    $("login").reset();
    notice("Signed in as " + session.user.name);
    await loadPicks();
  } catch (err) {
    $("issue").textContent = err.message;
  }
};
async function loadPicks() {
  if (session) picks = (await api("predictions")).picks;
  render();
}
const dot = (x) => '<span class="dot d' + x + '">' + x + "</span>";
function render() {
  const b = balls.at(-1);
  if (!b) return;
  localStorage.balls = JSON.stringify(balls);
  $("score").innerHTML =
    '<div class="line"><span class="tag">' +
    (online ? "● LIVE" : "SAVED") +
    "</span> Demo match &nbsp; • &nbsp; Innings " +
    b.innings +
    (b.target ? " &nbsp; • &nbsp; Target " + b.target : "") +
    '</div><div class="line big"><span class="team">' +
    b.team +
    '</span><span class="num">' +
    b.runs +
    "/" +
    b.wickets +
    "</span> (" +
    b.overs +
    " ov) &nbsp; CRR " +
    b.runRate.toFixed(2) +
    '</div><div class="line"><label>This over</label>' +
    b.recent.map(dot).join("") +
    "</div>";
  $("feed").innerHTML = balls
    .slice()
    .reverse()
    .map(
      (x) =>
        '<div class="row"><small>' +
        x.overs +
        "</small>" +
        dot(x.outcome) +
        "<span>" +
        x.commentary +
        "</span></div>",
    )
    .join("");
  $("card").innerHTML =
    "<h2>" +
    b.team +
    " · Batting</h2>" +
    Object.entries(b.batters)
      .map(
        ([name, v]) =>
          '<div class="row">' +
          name +
          (v.out ? " · out" : " *") +
          '<strong style="font-size:16px">' +
          v.runs +
          " (" +
          v.balls +
          ")</strong></div>",
      )
      .join("") +
    "<p>Extras " +
    b.extras +
    "</p>";
  const next = b.end || b.over === 20,
    innings = b.innings + Number(next),
    over = next ? 1 : b.over + 1;
  const pick = picks.find((p) => p.innings === innings && p.over === over);
  $("prompt").textContent =
    "How many runs in over " +
    over +
    (next ? " of the next innings" : "") +
    "?";
  $("hint").textContent = pick
    ? "Prediction saved · " + pick.bucket + " runs"
    : "Exact +10 pts   ·   Adjacent bucket +3 pts";
  $("choices").replaceChildren(
    ...["0-5", "6-10", "11+"].map((bucket) => {
      const btn = document.createElement("button");
      btn.textContent = bucket;
      btn.disabled = !!pick || !online;
      if (pick?.bucket === bucket) btn.className = "selected";
      btn.onclick = async () => {
        if (!session) return dialog.showModal();
        try {
          picks.push(await api("predictions", { innings, over, bucket }));
          render();
        } catch (err) {
          notice(err.message);
        }
      };
      return btn;
    }),
  );
}
function board(rows) {
  $("leaders").textContent = rows.length
    ? ""
    : "No scores yet. Make the first prediction!";
  rows.forEach((r, i) => {
    const row = document.createElement("div");
    row.className = "row";
    row.textContent = i + 1 + ". " + r.name + " · " + r.points + " pts";
    $("leaders").append(row);
  });
}
function chat() {
  const box = $("messages");
  box.textContent = messages.length ? "" : "Start the conversation.";
  for (const m of messages.slice(-50)) {
    const p = document.createElement("p");
    p.textContent = m.name + " · " + m.text;
    box.append(p);
  }
  box.scrollTop = box.scrollHeight;
}
document.querySelectorAll("nav button").forEach(
  (btn, i) =>
    (btn.onclick = () => {
      document.querySelector(".active").classList.remove("active");
      btn.classList.add("active");
      ["feed", "card", "chat"].forEach((id, j) => ($(id).hidden = i !== j));
      if (i === 2) chat();
    }),
);
for (const id of ["ask", "send"])
  $(id).onsubmit = async (e) => {
    e.preventDefault();
    if (!session) return dialog.showModal();
    const field = $(id).querySelector("input");
    try {
      if (id === "ask") {
        $("answer").textContent = "Checking deliveries…";
        $("answer").textContent = (
          await api("ask", { question: field.value })
        ).answer;
      } else await api("chat", { text: field.value });
      field.value = "";
    } catch (err) {
      if (id === "ask") $("answer").textContent = "";
      notice(err.message);
    }
  };
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
$("voice").hidden = !Speech;
$("voice").onclick = () => {
  if (!session) return dialog.showModal();
  const mic = new Speech();
  mic.lang = "en-IN";
  mic.onresult = (e) => {
    $("ask").querySelector("input").value = e.results[0][0].transcript;
    $("ask").requestSubmit();
    $("ask").scrollIntoView();
  };
  mic.onerror = () => notice("Voice unavailable. Type your question instead.");
  mic.start();
  notice("Listening…");
};
function connect() {
  const ws = new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/ws?matchId=demo&since=" +
      (balls.at(-1)?.seq || 0),
  );
  let frame;
  ws.onopen = () => {
    online = true;
    $("network").textContent = "● Connected";
    Promise.all([
      api("leaderboard").then((r) => board(r.leaderboard)),
      api("chat").then((r) => {
        messages = r.messages;
        chat();
      }),
      loadPicks(),
    ]).catch((e) => notice(e.message));
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "ball") {
      if (balls.length && m.seq !== balls.at(-1).seq + 1) {
        ws.close();
        return;
      }
      balls.push(m);
      balls = balls.slice(-40);
    } else if (m.type === "commentary") {
      const b = balls.find((x) => x.seq === m.seq);
      if (b) b.commentary = m.commentary;
    } else if (m.type === "board") return board(m.rows);
    else if (m.type === "chat") {
      messages = messages.slice(-49);
      messages.push(m);
      return chat();
    }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  };
  ws.onclose = () => {
    online = false;
    $("network").textContent = "Reconnecting…";
    render();
    if (!balls.length) $("score").textContent = "Waiting for connection…";
    setTimeout(connect, 1200);
  };
}
render();
connect();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
