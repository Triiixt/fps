const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));

const ARENE = 110;       // demi-taille de l'arène (les murs sont à 110). Même valeur dans index.html !
const LIM = ARENE - 2;   // limite de déplacement des joueurs
const MAX_JOUEURS = 8;   // par partie
const BALISE_RECHARGE = 20000; // ms avant de pouvoir reposer une balise
const BALISE_DUREE = 3000;     // ms pendant lesquelles les ennemis sont révélés
const SCORE_FIN = { ffa: 15, team: 30 };

// Décor : [x, z, largeur, profondeur, hauteur du dessus, hauteur du dessous (0 si absent)].
// Il bloque les joueurs ET les balles. Un bloc avec un dessous > 0 est suspendu (plancher, linteau...).
const DECOR_MAIN = [
  // Zone centrale
  [0, 0, 6, 6, 1], [-15, -10, 3, 3, 2], [15, 10, 3, 3, 2],
  [-20, 16, 4, 2, 2.5], [20, -16, 4, 2, 2.5],
  [0, -26, 12, 1.5, 3], [0, 26, 12, 1.5, 3], [-32, 0, 1.5, 12, 3], [32, 0, 1.5, 12, 3],
  [-10, 12, 2, 2, 6], [10, -12, 2, 2, 6], [-36, -32, 2, 2, 6], [36, 32, 2, 2, 6],
  [-24, -24, 3, 1.2, 1], [24, 24, 3, 1.2, 1], [10, 18, 1.2, 3, 1], [-10, -18, 1.2, 3, 1],
  // Agrandissement : murs, couverts et plateformes
  [-48, 22, 6, 2, 2.5], [48, -22, 6, 2, 2.5], [-22, -48, 2, 8, 3], [22, 48, 2, 8, 3],
  [0, -50, 14, 1.5, 3], [0, 50, 14, 1.5, 3], [-56, -4, 1.5, 12, 3], [56, 4, 1.5, 12, 3],
  [-50, -50, 3, 3, 6], [50, 50, 3, 3, 6], [-50, 50, 3, 3, 6], [50, -50, 3, 3, 6],
  [-40, 40, 4, 1.5, 1.2], [40, -40, 4, 1.5, 1.2], [-62, 30, 1.5, 4, 1.2], [62, -30, 1.5, 4, 1.2],
  [30, -60, 4, 1.5, 1.2], [-30, 60, 4, 1.5, 1.2],
  [-42, -12, 4, 4, 1.2], [42, 12, 4, 4, 1.2], [-14, 40, 5, 3, 2], [14, -40, 5, 3, 2],
  [-64, -58, 3, 3, 2.5], [64, 58, 3, 3, 2.5], [-66, 8, 2, 2, 2], [66, -8, 2, 2, 2],
];

// ---------- Le gros bâtiment central : 3 étages + toit accessible ----------
function construireBatiment() {
  const H = 4, E = 0.4, S = 15; // hauteur d'un étage, épaisseur d'un plancher, demi-côté du bâtiment (30 x 30)
  const b = [];
  const add = (x, z, w, d, haut, bas) => b.push([x, z, w, d, haut, bas || 0]);

  // Murs extérieurs : piliers pleins + 3 baies par côté (fenêtres). La baie du milieu est une grande porte au rez-de-chaussée.
  // type 0 = plein, 1 = fenêtre, 2 = fenêtre (porte au rez-de-chaussée)
  const coupes = [[-15, -12, 0], [-12, -6, 1], [-6, -3, 0], [-3, 3, 2], [3, 6, 0], [6, 12, 1], [12, 15, 0]];
  for (const [a, c, type] of coupes) {
    const l = c - a, m = (a + c) / 2;
    for (const [sgn, axe] of [[1, "x"], [-1, "x"], [1, "z"], [-1, "z"]]) {
      const fixe = sgn * (S - 0.5);
      let long = l, centre = m;
      if (axe === "z" && type === 0) { // évite que les piliers de coin se chevauchent
        if (a === -15) { long -= 1; centre += 0.5; }
        if (c === 15) { long -= 1; centre -= 0.5; }
      }
      const pose = (haut, bas) => (axe === "x" ? add(centre, fixe, long, 1, haut, bas) : add(fixe, centre, 1, long, haut, bas));
      if (type === 0) { pose(3 * H, 0); continue; }
      for (let k = 0; k < 3; k++) {
        const base = k * H;
        if (!(type === 2 && k === 0)) pose(base + 1, base); // appui de fenêtre
        pose(base + H, base + 3.2);                          // linteau
      }
    }
  }

  // Planchers (avec des trous pour les escaliers)
  const plancher = (k, trou) => {
    const haut = k * H, bas = haut - E, I = S - 1;
    const rect = (x0, x1, z0, z1) => {
      if (x1 - x0 > 0.01 && z1 - z0 > 0.01) add((x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0, haut, bas);
    };
    if (!trou) return rect(-I, I, -I, I);
    const [x0, x1, z0, z1] = trou;
    rect(-I, x0, -I, I); rect(x1, I, -I, I); rect(x0, x1, -I, z0); rect(x0, x1, z1, I);
  };
  plancher(1, [-14, -11, -14, -4.4]); // trou de l'escalier A (rez -> étage 1)
  plancher(2, [11, 14, 4.4, 14]);     // trou de l'escalier B (étage 1 -> étage 2)
  plancher(3, [-14, -11, -14, -4.4]); // trou de l'escalier C (étage 2 -> toit)

  // Escaliers : 12 marches de 0,33 m (on les monte en marchant, sans sauter)
  const escalier = (x, zDebut, sens, base) => {
    for (let i = 0; i < 12; i++) add(x, zDebut + sens * (0.8 * i + 0.4), 3, 0.8, base + ((i + 1) * H) / 12, base);
  };
  escalier(-12.5, -14, 1, 0);  // A : côté ouest, du rez-de-chaussée à l'étage 1
  escalier(12.5, 14, -1, H);   // B : côté est, de l'étage 1 à l'étage 2
  escalier(-12.5, -14, 1, 2 * H); // C : côté ouest, de l'étage 2 au toit

  // Piliers, colonne centrale et couverts à chaque étage
  for (let k = 0; k < 3; k++) {
    const base = k * H, haut = base + H - E;
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) add(sx * 6.5, sz * 6.5, 2, 2, haut, base);
    add(0, 0, 3, 3, haut, base);
    add(0, 9, 8, 0.8, base + 1.2, base); add(0, -9, 8, 0.8, base + 1.2, base);
    add(9, 0, 0.8, 6, base + 1.2, base); add(-9, 0, 0.8, 6, base + 1.2, base);
  }

  // Toit : rebord et quelques couverts
  add(0, S - 0.25, 2 * S, 0.5, 13.2, 3 * H); add(0, -(S - 0.25), 2 * S, 0.5, 13.2, 3 * H);
  add(S - 0.25, 0, 0.5, 2 * S - 1, 13.2, 3 * H); add(-(S - 0.25), 0, 0.5, 2 * S - 1, 13.2, 3 * H);
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) add(sx * 6, sz * 6, 3, 3, 13.5, 3 * H);
  return b;
}

// ---------- Génération du décor : bâtiment central, labyrinthe de cubes, murs, escaliers et plateformes ----------
// Toujours le même décor (graine fixe), symétrique dans les 4 quarts de l'arène pour rester équitable.
function alea(graine) {
  return () => {
    graine |= 0; graine = (graine + 0x6D2B79F5) | 0;
    let t = Math.imul(graine ^ (graine >>> 15), 1 | graine);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const touche = (a, b, marge) =>
  Math.abs(a[0] - b[0]) < (a[2] + b[2]) / 2 + marge && Math.abs(a[1] - b[1]) < (a[3] + b[3]) / 2 + marge;

function construireMap() {
  // Le décor d'origine est gardé, sauf ce qui se trouverait dans (ou contre) le bâtiment central
  const map = DECOR_MAIN.filter((b) => !touche(b, [0, 0, 36, 36], 2)).map((b) => b.slice()).concat(construireBatiment());
  const R = alea(20240607);
  const pick = (l) => l[Math.floor(R() * l.length)];
  const demi = (v) => Math.round(v * 2) / 2;
  const BORD = ARENE - 5; // les blocs aléatoires restent à l'intérieur de cette limite

  // Place un groupe de blocs dans les 4 quarts (miroirs). Refuse si ça chevauche quelque chose.
  function placer(blocs, marge) {
    const copies = [[1, 1], [-1, 1], [1, -1], [-1, -1]]
      .map(([sx, sz]) => blocs.map((b) => [b[0] * sx, b[1] * sz, b[2], b[3], b[4]]));
    const acceptes = [];
    for (const copie of copies) {
      for (const b of copie) {
        if (Math.abs(b[0]) + b[2] / 2 > BORD || Math.abs(b[1]) + b[3] / 2 > BORD) return false;
        if (map.some((o) => touche(o, b, marge)) || acceptes.some((o) => touche(o, b, marge))) return false;
      }
      acceptes.push(...copie);
    }
    map.push(...acceptes);
    return true;
  }

  // Escalier de 4 marches (0.7 / 1.4 / 2.1 / 2.8) qui mène à une plateforme haute (3.5)
  function escalier(x, z, axe) {
    const hs = [0.7, 1.4, 2.1, 2.8];
    const bl = hs.map((h, i) => (axe === "x" ? [x + i * 2, z, 2, 4, h] : [x, z + i * 2, 4, 2, h]));
    bl.push(axe === "x" ? [x + 9.5, z, 5, 5, 3.5] : [x, z + 9.5, 5, 5, 3.5]);
    return bl;
  }
  for (let i = 0, n = 0; i < 800 && n < 6; i++) {
    if (placer(escalier(demi(14 + R() * 70), demi(14 + R() * 70), R() < 0.5 ? "x" : "z"), 1.5)) n++;
  }

  // Cubes, caisses, murs, piliers et gros blocs
  for (let i = 0, n = 0; i < 15000 && n < 85; i++) {
    const type = R();
    let b;
    if (type < 0.35) {            // mur
      const l = demi(6 + R() * 10);
      b = R() < 0.5 ? [0, 0, l, 1.2, pick([2.5, 3])] : [0, 0, 1.2, l, pick([2.5, 3])];
    } else if (type < 0.7) {      // caisse
      b = [0, 0, demi(1.5 + R() * 2.5), demi(1.5 + R() * 2.5), pick([1, 1.2, 2, 2.5])];
    } else if (type < 0.85) {     // pilier
      const c = demi(1.5 + R());
      b = [0, 0, c, c, pick([3, 4, 6])];
    } else {                      // gros bloc
      b = [0, 0, demi(3 + R() * 3), demi(3 + R() * 3), pick([1.2, 2, 3, 4])];
    }
    b[0] = demi(b[2] / 2 + 1.5 + R() * (BORD - 2 - b[2]));
    b[1] = demi(b[3] / 2 + 1.5 + R() * (BORD - 2 - b[3]));
    if (placer([b], 2.2)) n++;
  }
  return map;
}
const MAP = construireMap();

// dg : dégâts d'une balle au corps. tete : multiplicateur à la tête.
// cad : ms entre deux tirs. disp : dispersion. tirs : nombre de plombs.
// pf/pl : distance où les dégâts commencent / finissent de baisser. min : part de dégâts gardée au loin.
const ARMES = [
  { nom: "Fusil d'assaut", dg: 20, tete: 1.6, cad: 100, disp: 0.012, tirs: 1, mag: 30, rec: 1800, pf: 30, pl: 90, min: 0.55 },
  { nom: "PM",             dg: 12, tete: 1.4, cad: 65,  disp: 0.03,  tirs: 1, mag: 35, rec: 1500, pf: 12, pl: 50, min: 0.45 },
  { nom: "Pompe",          dg: 13, tete: 1.3, cad: 850, disp: 0.075, tirs: 8, mag: 6,  rec: 2400, pf: 6,  pl: 22, min: 0.15 },
  { nom: "Sniper",         dg: 85, tete: 2.3, cad: 1300, disp: 0.001, tirs: 1, mag: 5, rec: 2600, pf: 200, pl: 200, min: 1 },
];

const rooms = {};   // nom de la partie -> { nom, mode, j: joueurs, sc: scores d'équipes }
const joueurs = {}; // id de connexion -> joueur
const num = Number.isFinite;

function facteur(a, d) {
  if (d <= a.pf) return 1;
  if (d >= a.pl) return a.min;
  return 1 - ((1 - a.min) * (d - a.pf)) / (a.pl - a.pf);
}

// Distance jusqu'à une sphère touchée par le tir (null si raté)
function sphere(o, v, c, r) {
  const l = [o[0] - c[0], o[1] - c[1], o[2] - c[2]];
  const b = l[0] * v[0] + l[1] * v[1] + l[2] * v[2];
  const disc = b * b - (l[0] * l[0] + l[1] * l[1] + l[2] * l[2] - r * r);
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t > 0 ? t : null;
}

// Distance jusqu'à un obstacle (null si le tir ne le touche pas)
function boite(o, v, b) {
  const mn = [b[0] - b[2] / 2, b[5] || 0, b[1] - b[3] / 2];
  const mx = [b[0] + b[2] / 2, b[4], b[1] + b[3] / 2];
  let t0 = 0, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(v[i]) < 1e-9) {
      if (o[i] < mn[i] || o[i] > mx[i]) return null;
    } else {
      let a = (mn[i] - o[i]) / v[i], c = (mx[i] - o[i]) / v[i];
      if (a > c) [a, c] = [c, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, c);
      if (t0 > t1) return null;
    }
  }
  return t0 > 0 ? t0 : null;
}

// Trajectoire d'une balise lancée : elle rebondit sur les murs et se pose sur le sol, un étage ou un toit.
function trajetBalise(o, v) {
  const pos = o.slice();
  const vit = [v[0] * 15, v[1] * 15 + 2, v[2] * 15];
  const arr = (c) => Math.round(c * 100) / 100;
  const pas = [pos.map(arr)];
  const dt = 0.04;
  for (let i = 0; i < 100; i++) {
    vit[1] -= 20 * dt;
    let nx = Math.max(-LIM, Math.min(LIM, pos[0] + vit[0] * dt));
    let ny = pos[1] + vit[1] * dt;
    let nz = Math.max(-LIM, Math.min(LIM, pos[2] + vit[2] * dt));
    let pose = false;
    for (const b of MAP) {
      const bas = b[5] || 0, haut = b[4];
      if (Math.abs(nx - b[0]) >= b[2] / 2 + 0.15 || Math.abs(nz - b[1]) >= b[3] / 2 + 0.15) continue;
      if (ny >= haut || ny <= bas - 0.15) continue;
      if (pos[1] >= haut) { ny = haut; pose = true; }                            // tombe sur le dessus
      else if (pos[1] <= bas) { vit[1] = -Math.abs(vit[1]) * 0.3; ny = pos[1]; } // tape le dessous
      else if (Math.abs(pos[0] - b[0]) >= b[2] / 2 + 0.15) { vit[0] *= -0.3; nx = pos[0]; }
      else { vit[2] *= -0.3; nz = pos[2]; }
    }
    if (ny <= 0) { ny = 0; pose = true; }
    pos[0] = nx; pos[1] = ny; pos[2] = nz;
    pas.push(pos.map(arr));
    if (pose) break;
  }
  return pas;
}

function libre(x, z) {
  return MAP.every(([bx, bz, w, d]) => Math.abs(x - bx) > w / 2 + 1.5 || Math.abs(z - bz) > d / 2 + 1.5);
}

function reapparaitre(id) {
  const p = joueurs[id];
  if (!p) return;
  p.hp = 100;
  p.y = 0;
  p.rl = 0;
  p.baliseOk = 0;
  p.ammo = ARMES.map((a) => a.mag);
  let essais = 0;
  do {
    p.x = (Math.random() * 2 - 1) * (LIM - 4);
    p.z = (Math.random() * 2 - 1) * (LIM - 4);
  } while (!libre(p.x, p.z) && ++essais < 40);
  io.to(id).emit("respawn", { x: p.x, z: p.z });
}

function recharger(p) {
  const a = ARMES[p.arme];
  if (p.rl || p.ammo[p.arme] >= a.mag) return;
  p.rl = Date.now() + a.rec;
  p.rlArme = p.arme;
}

function verifierFin(R) {
  if (R.fin) return;
  let gagnant = null;
  if (R.mode === "team") {
    if (R.sc.r >= SCORE_FIN.team) gagnant = "L'équipe rouge";
    else if (R.sc.b >= SCORE_FIN.team) gagnant = "L'équipe bleue";
  } else {
    const p = Object.values(R.j).find((q) => q.k >= SCORE_FIN.ffa);
    if (p) gagnant = p.nom;
  }
  if (!gagnant) return;
  R.fin = true;
  const cl = Object.values(R.j)
    .sort((a, b) => b.k - a.k || a.m - b.m)
    .map((q) => ({ nom: q.nom, k: q.k, m: q.m }));
  io.to(R.nom).emit("fin", { txt: `${gagnant} gagne la partie !`, cl });
  setTimeout(() => {
    R.fin = false;
    R.sc = { r: 0, b: 0 };
    for (const id in R.j) {
      R.j[id].k = 0;
      R.j[id].m = 0;
      reapparaitre(id);
    }
  }, 6000);
}

function infliger(R, p, idCible, dg, tete) {
  const q = R.j[idCible];
  if (!q || q.hp <= 0) return;
  q.hp -= dg;
  let mort = false;
  if (q.hp <= 0) {
    q.hp = 0;
    mort = true;
    p.k++;
    q.m++;
    if (R.mode === "team") R.sc[p.team]++;
    io.to(R.nom).emit("kill", { a: p.nom, v: q.nom, w: ARMES[p.arme].nom, t: tete });
    setTimeout(() => reapparaitre(idCible), 3000);
    verifierFin(R);
  }
  io.to(p.id).emit("hit", { tete, mort });
}

function quitter(id) {
  const p = joueurs[id];
  if (!p) return;
  const R = rooms[p.room];
  if (R) {
    delete R.j[id];
    if (Object.keys(R.j).length === 0) delete rooms[R.nom];
  }
  delete joueurs[id];
}

io.on("connection", (socket) => {
  socket.on("salons", (ack) => {
    if (typeof ack !== "function") return;
    ack(Object.values(rooms).map((R) => ({ nom: R.nom, mode: R.mode, n: Object.keys(R.j).length })));
  });

  socket.on("join", (d, ack) => {
    if (typeof ack !== "function" || !d) return;
    if (joueurs[socket.id]) return ack({ erreur: "Tu es déjà dans une partie." });
    const nomSalon = String(d.room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "AMIS";
    const nom = String(d.nom || "").replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 12)
      || "Joueur" + Math.floor(Math.random() * 90 + 10);

    let R = rooms[nomSalon];
    if (!R) {
      R = rooms[nomSalon] = { nom: nomSalon, mode: d.mode === "team" ? "team" : "ffa", j: {}, sc: { r: 0, b: 0 }, fin: false };
    }
    if (Object.keys(R.j).length >= MAX_JOUEURS) return ack({ erreur: "Cette partie est pleine." });

    const nbRouge = Object.values(R.j).filter((q) => q.team === "r").length;
    const nbBleu = Object.values(R.j).length - nbRouge;
    const team = nbRouge <= nbBleu ? "r" : "b";
    const hue = R.mode === "team" ? (team === "r" ? 0 : 210) : Math.floor(Math.random() * 360);

    const p = {
      id: socket.id, room: nomSalon, nom, team, hue,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100, k: 0, m: 0, last: 0,
      arme: Number.isInteger(d.arme) && d.arme >= 0 && d.arme < ARMES.length ? d.arme : 0,
      ammo: ARMES.map((a) => a.mag), rl: 0, rlArme: 0, baliseOk: 0,
    };
    joueurs[socket.id] = p;
    R.j[socket.id] = p;
    socket.join(nomSalon);
    ack({ map: MAP, mode: R.mode, arene: ARENE });
    reapparaitre(socket.id);
  });

  socket.on("move", (m) => {
    const p = joueurs[socket.id];
    if (!p || p.hp <= 0 || !m) return;
    if (num(m.x) && num(m.y) && num(m.z) && num(m.yaw)) {
      p.x = Math.max(-LIM, Math.min(LIM, m.x));
      p.z = Math.max(-LIM, Math.min(LIM, m.z));
      p.y = Math.max(0, Math.min(30, m.y));
      p.yaw = m.yaw;
      if (num(m.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, m.pitch));
    }
  });

  socket.on("arme", (i) => {
    const p = joueurs[socket.id];
    if (!p || !Number.isInteger(i) || i < 0 || i >= ARMES.length) return;
    p.arme = i;
    p.rl = 0; // changer d'arme annule le rechargement
  });

  socket.on("recharge", () => {
    const p = joueurs[socket.id];
    if (p && p.hp > 0) recharger(p);
  });

  socket.on("shoot", (d) => {
    const p = joueurs[socket.id];
    if (!p || p.hp <= 0 || !d || p.rl) return;
    if (![d.dx, d.dy, d.dz].every(num)) return;
    const len = Math.hypot(d.dx, d.dy, d.dz);
    if (len === 0) return;
    const a = ARMES[p.arme];
    const now = Date.now();
    if (now - p.last < a.cad - 10) return;
    if (p.ammo[p.arme] <= 0) return recharger(p);
    p.last = now;
    p.ammo[p.arme]--;

    const R = rooms[p.room];
    const o = [p.x, p.y + 1.6, p.z];
    const base = [d.dx / len, d.dy / len, d.dz / len];
    const rayons = [];
    const acc = {};

    for (let i = 0; i < a.tirs; i++) {
      const w = base.map((c) => c + (Math.random() * 2 - 1) * a.disp);
      const l = Math.hypot(w[0], w[1], w[2]);
      const v = w.map((c) => c / l);

      // Le décor arrête la balle
      let tmax = 150;
      for (const b of MAP) {
        const t = boite(o, v, b);
        if (t !== null && t < tmax) tmax = t;
      }

      // Joueur le plus proche touché avant l'obstacle
      let cible = null, tc = tmax, tete = false;
      for (const id in R.j) {
        const q = R.j[id];
        if (q === p || q.hp <= 0) continue;
        if (R.mode === "team" && q.team === p.team) continue;
        for (const [cy, r, estTete] of [[0.9, 0.55, false], [1.6, 0.3, true]]) {
          const t = sphere(o, v, [q.x, q.y + cy, q.z], r);
          if (t !== null && t < tc) { tc = t; cible = id; tete = estTete; }
        }
      }
      if (cible) {
        const dg = a.dg * facteur(a, tc) * (tete ? a.tete : 1);
        acc[cible] = acc[cible] || { dg: 0, tete: false };
        acc[cible].dg += dg;
        if (tete) acc[cible].tete = true;
      }
      rayons.push([v[0], v[1], v[2], tc]);
    }

    io.to(R.nom).emit("shot", { id: socket.id, o, r: rayons, hue: p.hue, w: p.arme });
    for (const id in acc) infliger(R, p, id, Math.round(acc[id].dg), acc[id].tete);
    if (p.ammo[p.arme] <= 0) recharger(p);
  });

  // 5e objet : la balise radar. On la LANCE là où on vise ; une fois posée, elle révèle les ennemis à toi (et à ton équipe).
  socket.on("balise", (d) => {
    const p = joueurs[socket.id];
    if (!p || p.hp <= 0) return;
    const R = rooms[p.room];
    const now = Date.now();
    if (!R || now < p.baliseOk) return;
    let v = [0, -1, 0]; // sans direction : posée à tes pieds
    if (d && [d.dx, d.dy, d.dz].every(num)) {
      const l = Math.hypot(d.dx, d.dy, d.dz);
      if (l > 0) v = [d.dx / l, d.dy / l, d.dz / l];
    }
    p.baliseOk = now + BALISE_RECHARGE;
    const chemin = trajetBalise([p.x, p.y + 1.5, p.z], v);
    const duree = (chemin.length - 1) * 40;
    io.to(R.nom).emit("balisePosee", { chemin, dt: 40 });
    // le radar s'active quand la balise touche le sol
    setTimeout(() => {
      if (rooms[R.nom] !== R) return;
      for (const id in R.j) {
        if (id === p.id || (R.mode === "team" && R.j[id].team === p.team)) io.to(id).emit("scan", { ms: BALISE_DUREE });
      }
    }, duree);
  });

  socket.on("disconnect", () => quitter(socket.id));
});

// État envoyé à chaque partie 20 fois par seconde
setInterval(() => {
  const t = Date.now();
  for (const nom in rooms) {
    const R = rooms[nom];
    const j = {};
    for (const id in R.j) {
      const p = R.j[id];
      if (p.rl && p.rl <= t) {
        p.ammo[p.rlArme] = ARMES[p.rlArme].mag;
        p.rl = 0;
      }
      j[id] = {
        x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: Math.ceil(p.hp), k: p.k, m: p.m,
        hue: p.hue, nom: p.nom, arme: p.arme, pi: p.pitch, t: p.team, bal: Math.max(0, p.baliseOk - t), am: p.ammo[p.arme], rl: p.rl ? 1 : 0,
      };
    }
    io.to(nom).emit("state", { j, mode: R.mode, sc: R.sc });
  }
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Jeu lancé sur http://localhost:${PORT}`));
