// Makoon Prestige — serveur de l'application de gestion et du site clients
// Node + Express + PostgreSQL. Démarrage : `npm start` (variables DATABASE_URL et SESSION_SECRET).
'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET manquant : les sessions seront perdues au redémarrage.');
const ssl = process.env.DATABASE_SSL === 'false' || /localhost|127\.0\.0\.1|@[^.]+\//.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false };
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 5 });
const q = (sql, params) => pool.query(sql, params);

// ---------- droits ----------
const ALL = ['vendre', 'caisse', 'depenses', 'stock', 'arrivages', 'articles', 'prix_achat', 'cmd_clients', 'cmd_fourn', 'analyse', 'compta', 'utilisateurs'];
const LEVELS = {
  gerant: ALL,
  caissiere: ['vendre', 'caisse', 'depenses', 'stock', 'arrivages', 'cmd_clients'],
  vendeuse: ['vendre', 'stock', 'cmd_clients'],
  magasinier: ['stock', 'arrivages', 'articles', 'prix_achat', 'cmd_fourn'],
  bloque: []
};
// qui peut lire / écrire chaque collection
const COLS = {
  articles:  { read: ['stock', 'vendre', 'arrivages', 'articles', 'cmd_fourn', 'analyse'], write: ['articles', 'arrivages', 'vendre', 'cmd_fourn'], del: ['articles'] },
  mouvements:{ read: ALL, write: ['articles', 'arrivages', 'vendre', 'cmd_fourn'], del: [] },
  ventes:    { read: ['vendre', 'caisse', 'depenses', 'analyse', 'compta', 'cmd_clients'], write: ['vendre', 'caisse', 'cmd_clients'], del: [] },
  depenses:  { read: ['caisse', 'depenses', 'analyse', 'compta'], write: ['depenses', 'cmd_fourn', 'cmd_clients'], del: [] },
  caisses:   { read: ALL, write: ['caisse'], del: [] },
  commandes: { read: ['cmd_clients', 'cmd_fourn', 'analyse'], write: ['cmd_clients', 'cmd_fourn'], del: [] }
};
const permsOf = u => (u.owner ? ALL : (u.perms || []).filter(p => ALL.includes(p)));
const any = (u, list) => permsOf(u).some(p => list.includes(p));

// ---------- mots de passe et sessions ----------
function hashPw(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(String(pw), salt, 64); return salt.toString('hex') + ':' + h.toString('hex'); }
function checkPw(pw, stored) {
  const [s, h] = String(stored || '').split(':'); if (!s || !h) return false;
  const x = crypto.scryptSync(String(pw), Buffer.from(s, 'hex'), 64); return crypto.timingSafeEqual(x, Buffer.from(h, 'hex'));
}
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function makeToken(uid, gen) { const exp = Date.now() + 30 * 864e5; const v = `${uid}.${gen}.${exp}`; return v + '.' + sign(v); }
function readToken(t) {
  const p = String(t || '').split('.'); if (p.length !== 4) return null;
  const v = p.slice(0, 3).join('.'); const s = sign(v);
  if (s.length !== p[3].length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(p[3]))) return null;
  if (+p[2] < Date.now()) return null; return { uid: p[0], gen: +p[1] };
}
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
function setSession(res, u) {
  res.setHeader('Set-Cookie', `mk_s=${makeToken(u.id, u.gen || 0)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}
const nid = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
const pub = u => ({ id: u.id, nom: u.nom, login: u.login, niveau: u.niveau, perms: permsOf(u), owner: u.owner, actif: u.actif, vu: +u.vu || null });

// ---------- base de données ----------
async function migrate() {
  await q(`CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY, login text UNIQUE NOT NULL, nom text NOT NULL, pass text NOT NULL,
    niveau text, perms jsonb NOT NULL DEFAULT '[]', owner boolean NOT NULL DEFAULT false, actif boolean NOT NULL DEFAULT true, gen int NOT NULL DEFAULT 0, cree bigint, vu bigint)`);
  await q(`CREATE TABLE IF NOT EXISTS docs(col text NOT NULL, id text NOT NULL, data jsonb NOT NULL, version int NOT NULL DEFAULT 1, updated bigint, PRIMARY KEY(col,id))`);
  await q(`CREATE TABLE IF NOT EXISTS photos(id text PRIMARY KEY, type text NOT NULL, data bytea NOT NULL, cree bigint)`);
  await q(`CREATE INDEX IF NOT EXISTS docs_date ON docs(col, ((data->>'date')::numeric) DESC NULLS LAST)`).catch(() => {});
}

// ---------- temps réel (Server-Sent Events) ----------
const clients = new Set();
function broadcast(col) { for (const r of clients) r.write(`data: ${col}\n\n`); }
setInterval(() => { for (const r of clients) r.write(': ping\n\n'); }, 25000);

// ---------- application ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });
app.use('/api', express.json({ limit: '1mb' }));
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => { if (e.status) return res.status(e.status).json({ error: e.message }); console.error(e); res.status(500).json({ error: 'Erreur serveur' }); });

async function auth(req, res, next) {
  const t = readToken(cookies(req).mk_s); if (!t) return res.status(401).json({ error: 'Non connecté' });
  const { rows } = await q('SELECT * FROM users WHERE id=$1', [t.uid]); const u = rows[0];
  if (!u || !u.actif || u.gen !== t.gen) return res.status(401).json({ error: 'Session expirée' });
  req.user = u;
  if (!u.vu || Date.now() - u.vu > 5 * 60e3) q('UPDATE users SET vu=$1 WHERE id=$2', [Date.now(), u.id]).catch(() => {});
  next();
}
const need = list => (req, res, next) => any(req.user, list) ? next() : res.status(403).json({ error: 'Accès refusé' });

// limite simple contre les abus (connexion, commandes en ligne)
const hits = new Map();
const limit = (key, max, ms) => (req, res, next) => {
  const k = key + ':' + req.ip, now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < ms);
  if (a.length >= max) return res.status(429).json({ error: 'Trop de tentatives, réessayez plus tard.' });
  a.push(now); hits.set(k, a); next();
};

// --- première installation
app.get('/api/setup', wrap(async (req, res) => { const { rows } = await q('SELECT count(*)::int n FROM users'); res.json({ needed: rows[0].n === 0 }); }));
app.post('/api/setup', limit('setup', 10, 3600e3), wrap(async (req, res) => {
  const { nom, login, password } = req.body || {};
  if (!nom || !login || String(password || '').length < 6) return res.status(400).json({ error: 'Nom, identifiant et mot de passe (6 caractères minimum) obligatoires.' });
  const c = await pool.connect();
  try {
    await c.query('BEGIN'); await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
    const { rows } = await c.query('SELECT count(*)::int n FROM users');
    if (rows[0].n) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'Déjà installé.' }); }
    const u = { id: nid(), login: String(login).trim().toLowerCase(), nom: String(nom).trim(), gen: 0 };
    await c.query('INSERT INTO users(id,login,nom,pass,niveau,perms,owner,cree) VALUES($1,$2,$3,$4,$5,$6,true,$7)', [u.id, u.login, u.nom, hashPw(password), 'gerant', JSON.stringify(ALL), Date.now()]);
    await c.query('COMMIT'); setSession(res, u); res.json({ ok: true });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

// --- connexion
app.post('/api/login', limit('login', 15, 15 * 60e3), wrap(async (req, res) => {
  const { login, password } = req.body || {};
  const { rows } = await q('SELECT * FROM users WHERE login=$1', [String(login || '').trim().toLowerCase()]); const u = rows[0];
  if (!u || !checkPw(password, u.pass)) return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect.' });
  if (!u.actif) return res.status(403).json({ error: 'Ce compte est désactivé. Voyez le gérant.' });
  setSession(res, u); res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', 'mk_s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', wrap(auth), (req, res) => res.json(pub(req.user)));
app.post('/api/me/password', wrap(auth), wrap(async (req, res) => {
  const { old, password } = req.body || {};
  if (!checkPw(old, req.user.pass)) return res.status(400).json({ error: 'Ancien mot de passe incorrect.' });
  if (String(password || '').length < 6) return res.status(400).json({ error: '6 caractères minimum.' });
  const { rows } = await q('UPDATE users SET pass=$1, gen=gen+1 WHERE id=$2 RETURNING *', [hashPw(password), req.user.id]);
  setSession(res, rows[0]); res.json({ ok: true });
}));
// noms de l'équipe (pour afficher qui a vendu)
app.get('/api/names', wrap(auth), wrap(async (req, res) => { const { rows } = await q('SELECT id, nom FROM users'); res.json(rows); }));

// --- gestion de l'équipe
app.get('/api/users', wrap(auth), need(['utilisateurs']), wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM users ORDER BY owner DESC, nom'); res.json(rows.map(pub));
}));
function cleanPerms(niveau, perms) {
  if (Array.isArray(perms)) return perms.filter(p => ALL.includes(p));
  return LEVELS[niveau] || [];
}
app.post('/api/users', wrap(auth), need(['utilisateurs']), wrap(async (req, res) => {
  const { nom, login, password, niveau, perms } = req.body || {};
  if (!nom || !login || String(password || '').length < 6) return res.status(400).json({ error: 'Nom, identifiant et mot de passe (6 caractères minimum) obligatoires.' });
  const l = String(login).trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(l)) return res.status(400).json({ error: 'Identifiant : 3 à 30 lettres ou chiffres, sans espace ni accent.' });
  const ex = await q('SELECT 1 FROM users WHERE login=$1', [l]); if (ex.rows.length) return res.status(409).json({ error: 'Cet identifiant est déjà pris.' });
  const id = nid();
  await q('INSERT INTO users(id,login,nom,pass,niveau,perms,cree) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, l, String(nom).trim(), hashPw(password), niveau || 'perso', JSON.stringify(cleanPerms(niveau, perms)), Date.now()]);
  broadcast('users'); res.json({ id });
}));
app.put('/api/users/:id', wrap(auth), need(['utilisateurs']), wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM users WHERE id=$1', [req.params.id]); const u = rows[0];
  if (!u) return res.status(404).json({ error: 'Introuvable' });
  if (u.owner && u.id !== req.user.id) return res.status(403).json({ error: 'Le compte du propriétaire ne peut pas être modifié.' });
  const b = req.body || {};
  const nom = b.nom ? String(b.nom).trim() : u.nom;
  const niveau = b.niveau || u.niveau;
  const perms = u.owner ? ALL : (b.perms || b.niveau ? cleanPerms(b.niveau, b.perms) : u.perms);
  const actif = u.owner ? true : (typeof b.actif === 'boolean' ? b.actif : u.actif);
  let pass = u.pass, gen = u.gen;
  if (b.password) { if (String(b.password).length < 6) return res.status(400).json({ error: '6 caractères minimum.' }); pass = hashPw(b.password); gen++; }
  if (!actif && u.actif) gen++; // déconnecte un compte désactivé
  await q('UPDATE users SET nom=$1, niveau=$2, perms=$3, actif=$4, pass=$5, gen=$6 WHERE id=$7', [nom, niveau, JSON.stringify(perms), actif, pass, gen, u.id]);
  broadcast('users'); res.json({ ok: true });
}));

// --- données de la boutique
function colRule(req, res, op) {
  const r = COLS[req.params.col]; if (!r) { res.status(404).json({ error: 'Collection inconnue' }); return null; }
  if (!any(req.user, r[op])) { res.status(403).json({ error: 'Accès refusé' }); return null; }
  return r;
}
const hidePrices = (u, col, data) => {
  if (any(u, ['prix_achat', 'analyse', 'compta'])) return data;
  if (col === 'articles') { const { prixAchat, ...d } = data; return d; }
  if (col === 'ventes' && Array.isArray(data.lignes)) return { ...data, lignes: data.lignes.map(({ prixAchat, ...l }) => l) };
  return data;
};
app.get('/api/docs/:col', wrap(auth), wrap(async (req, res) => {
  if (!colRule(req, res, 'read')) return;
  const f = /^[a-zA-Z]{1,20}$/.test(req.query.orderBy || '') ? req.query.orderBy : null;
  const dir = req.query.dir === 'asc' ? 'ASC' : 'DESC';
  const lim = Math.min(5000, Math.max(1, +req.query.limit || 5000));
  const sql = `SELECT id, data, version FROM docs WHERE col=$1 ${f ? `ORDER BY (data->>'${f}')::numeric ${dir} NULLS LAST` : ''} LIMIT ${lim}`;
  const { rows } = await q(sql, [req.params.col]);
  res.json(rows.map(r => ({ id: r.id, data: hidePrices(req.user, req.params.col, r.data), version: r.version })));
}));
app.get('/api/docs/:col/:id', wrap(auth), wrap(async (req, res) => {
  if (!colRule(req, res, 'read')) return;
  const { rows } = await q('SELECT data, version FROM docs WHERE col=$1 AND id=$2', [req.params.col, req.params.id]);
  res.json(rows[0] ? { exists: true, data: hidePrices(req.user, req.params.col, rows[0].data), version: rows[0].version } : { exists: false });
}));
// protège les prix d'achat : seul celui qui a le droit les modifie ; les ventes reçoivent le vrai prix d'achat
async function protect(u, col, id, data, replace) {
  if (col === 'articles' && !any(u, ['articles'])) {
    // sans le droit « articles » : seulement ajouter une photo (ou mettre à jour le prix d'achat à la réception d'une commande)
    if (replace) { const e = new Error('Accès refusé'); e.status = 403; throw e; }
    for (const k of Object.keys(data)) if (!(k === 'photo' || (k === 'prixAchat' && any(u, ['prix_achat', 'cmd_fourn'])))) delete data[k];
  }
  if (col === 'articles' && !any(u, ['prix_achat'])) {
    delete data.prixAchat;
    if (replace) { const { rows } = await q(`SELECT data->'prixAchat' p FROM docs WHERE col='articles' AND id=$1`, [id]); if (rows[0]?.p != null) data.prixAchat = rows[0].p; }
  }
  if (col === 'ventes' && Array.isArray(data.lignes) && data.lignes.length) {
    const { rows } = await q(`SELECT id, data->>'prixAchat' p FROM docs WHERE col='articles' AND id = ANY($1)`, [data.lignes.map(l => String(l.articleId))]);
    const m = Object.fromEntries(rows.map(r => [r.id, +r.p || 0]));
    data.lignes = data.lignes.map(l => ({ ...l, prixAchat: l.articleId in m ? m[l.articleId] : (+l.prixAchat || 0) }));
  }
  return data;
}
app.put('/api/docs/:col/:id', wrap(auth), wrap(async (req, res) => {
  if (!colRule(req, res, 'write')) return;
  const data = await protect(req.user, req.params.col, req.params.id, req.body && typeof req.body === 'object' ? req.body : {}, true);
  await q(`INSERT INTO docs(col,id,data,updated) VALUES($1,$2,$3,$4) ON CONFLICT(col,id) DO UPDATE SET data=EXCLUDED.data, version=docs.version+1, updated=EXCLUDED.updated`,
    [req.params.col, req.params.id, JSON.stringify(data), Date.now()]);
  broadcast(req.params.col); res.json({ ok: true });
}));
app.patch('/api/docs/:col/:id', wrap(auth), wrap(async (req, res) => {
  if (!colRule(req, res, 'write')) return;
  const data = await protect(req.user, req.params.col, req.params.id, req.body && typeof req.body === 'object' ? req.body : {}, false);
  const { rowCount } = await q('UPDATE docs SET data=data || $3::jsonb, version=version+1, updated=$4 WHERE col=$1 AND id=$2', [req.params.col, req.params.id, JSON.stringify(data), Date.now()]);
  if (!rowCount) return res.status(404).json({ error: 'Introuvable' });
  broadcast(req.params.col); res.json({ ok: true });
}));
// sortie de stock sûre : refuse si le stock est insuffisant, même si deux vendeuses encaissent en même temps
app.post('/api/stock/:id', wrap(auth), need(['vendre', 'arrivages', 'articles', 'cmd_fourn']), wrap(async (req, res) => {
  const d = Math.trunc(+req.body?.delta || 0); if (!d) return res.status(400).json({ error: 'Quantité invalide' });
  if (d > 0 && !any(req.user, ['arrivages', 'articles', 'cmd_fourn'])) return res.status(403).json({ error: 'Accès refusé' });
  const { rows } = await q(`UPDATE docs SET data=jsonb_set(data,'{stock}',to_jsonb(COALESCE((data->>'stock')::int,0)+$2)), version=version+1, updated=$3
    WHERE col='articles' AND id=$1 AND COALESCE((data->>'stock')::int,0)+$2 >= 0 RETURNING (data->>'stock')::int stock`, [req.params.id, d, Date.now()]);
  if (!rows.length) return res.status(409).json({ error: 'Stock insuffisant' });
  broadcast('articles'); res.json({ stock: rows[0].stock });
}));
app.delete('/api/docs/:col/:id', wrap(auth), wrap(async (req, res) => {
  if (!colRule(req, res, 'del')) return;
  await q('DELETE FROM docs WHERE col=$1 AND id=$2', [req.params.col, req.params.id]); broadcast(req.params.col); res.json({ ok: true });
}));
app.get('/api/events', wrap(auth), (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write(': ok\n\n'); clients.add(res); req.on('close', () => clients.delete(res));
});

// --- photos
app.post('/api/photos', wrap(auth), need(['articles', 'vendre', 'arrivages']), express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Photo vide' });
  const id = crypto.randomBytes(16).toString('hex');
  await q('INSERT INTO photos(id,type,data,cree) VALUES($1,$2,$3,$4)', [id, req.headers['content-type'], req.body, Date.now()]);
  res.json({ id, url: '/_blob/' + id });
}));
app.get('/_blob/:id', wrap(async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.id)) return res.status(404).end();
  const { rows } = await q('SELECT type, data FROM photos WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).end();
  res.set({ 'Content-Type': rows[0].type, 'Cache-Control': 'public, max-age=31536000, immutable' }).send(rows[0].data);
}));

// --- site clients : catalogue public et commandes en ligne
app.get('/api/catalogue', wrap(async (req, res) => {
  const { rows } = await q(`SELECT id, data FROM docs WHERE col='articles'`);
  res.set('Cache-Control', 'no-cache').json(rows.map(r => r.data.enLigne === false || !(+r.data.prixVente > 0) ? null : ({
    id: r.id, nom: r.data.nom, couleur: r.data.couleur || '', categorie: r.data.categorie || 'Autre', public: r.data.public || '',
    taille: r.data.taille || '', prix: +r.data.prixVente, dispo: (+r.data.stock || 0) > 0, photo: r.data.photo ? '/_blob/' + r.data.photo : ''
  })).filter(Boolean));
}));
app.post('/api/commande-en-ligne', limit('cmd', 8, 3600e3), wrap(async (req, res) => {
  const b = req.body || {}; const nom = String(b.nom || '').trim().slice(0, 80);
  const lignes = Array.isArray(b.lignes) ? b.lignes.slice(0, 40) : [];
  if (!nom || !lignes.length) return res.status(400).json({ error: 'Commande incomplète' });
  const ids = lignes.map(l => String(l.id)); const { rows } = await q(`SELECT id, data FROM docs WHERE col='articles' AND id = ANY($1)`, [ids]);
  const byId = Object.fromEntries(rows.map(r => [r.id, r.data]));
  const L = lignes.map(l => ({ a: byId[String(l.id)], q: Math.max(1, Math.min(50, Math.trunc(+l.q || 1))) })).filter(x => x.a);
  if (!L.length) return res.status(400).json({ error: 'Articles introuvables' });
  const total = L.reduce((s, x) => s + x.q * (+x.a.prixVente || 0), 0);
  const desc = L.map(x => `${x.q} × ${x.a.nom}${x.a.taille ? ' (T. ' + x.a.taille + ')' : ''}${x.a.couleur ? ' — ' + x.a.couleur : ''}${(+x.a.stock || 0) < x.q ? ' [à commander]' : ''}`).join(' ; ');
  const liv = b.mode === 'Livraison';
  const numero = 'W' + Date.now().toString(36).toUpperCase().slice(-6);
  const doc = { type: 'client', source: 'site', numero, client: nom, tel: String(b.tel || '').slice(0, 30), description: desc + (liv ? ' — Livraison : ' + String(b.adresse || '').slice(0, 200) : ' — Retrait en boutique') + (b.note ? ' — ' + String(b.note).slice(0, 200) : ''),
    prix: total, acompte: 0, echeance: '', statut: 'en_attente', date: Date.now(), par: null };
  await q('INSERT INTO docs(col,id,data,updated) VALUES($1,$2,$3,$4)', ['commandes', nid(), JSON.stringify(doc), Date.now()]);
  broadcast('commandes'); res.json({ ok: true, numero });
}));

// --- pages
app.use('/gestion', express.static(path.join(__dirname, 'public/gestion'), { index: 'index.html', maxAge: 0 }));
app.use('/', express.static(path.join(__dirname, 'public/site'), { index: 'index.html', maxAge: 0 }));
app.get('/health', (req, res) => res.send('ok'));

migrate().then(() => app.listen(PORT, () => console.log('Makoon Prestige en ligne sur le port ' + PORT)))
  .catch(e => { console.error('Base de données inaccessible :', e.message); process.exit(1); });
