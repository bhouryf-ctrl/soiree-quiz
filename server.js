// Serveur du jeu, Node 18 ou plus.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const qrcode = require('qrcode-generator');
const { THEMES, COUPLE, MOTS, MOTS_TN } = require('./questions.js');
const DIFFICILES = require('./questions-difficiles.js');

const PORT = process.env.PORT || 3000;
const T_QUIZ = Number(process.env.TEMPS_QUIZ || 20) * 1000;
const T_COUPLE = Number(process.env.TEMPS_COUPLE || 45) * 1000;
const T_DESSIN = Number(process.env.TEMPS_DESSIN || 90) * 1000;
const NB_EQUIPES = 6;
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));
const TOILE = fs.readFileSync(path.join(__dirname, 'toile.js'));
const PAGE_TV = fs.readFileSync(path.join(__dirname, 'tv.html'));

const salles = new Map();

function melange(t) {
  const a = t.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function nouveauCode() {
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => L[crypto.randomInt(L.length)]).join(''); } while (salles.has(c));
  return c;
}

function erreur(msg) { const e = new Error(msg); e.client = true; return e; }

function creerSalle() {
  if (salles.size >= 300) throw erreur('Trop de parties en cours, réessayez plus tard.');
  const s = {
    code: nouveauCode(), joueurs: [], ecrans: new Set(), hote: null, phase: 'salon',
    reglages: { themes: Object.keys(THEMES), nb: 3, niveau: 'mixte', couple: true, dessin: true },
    vues: new Set(), prevues: new Set(), manches: [], m: -1, q: -1, question: null, dessin: [], dessinateur: null, essais: [], timer: null, fin: 0, numero: 0, vu: Date.now(),
  };
  salles.set(s.code, s);
  return s;
}

function ajouterJoueur(s, nom, equipe) {
  nom = String(nom || '').trim().slice(0, 16);
  equipe = Number(equipe);
  if (!nom) throw erreur('Il faut un prénom.');
  if (!Number.isInteger(equipe) || equipe < 0 || equipe >= NB_EQUIPES) throw erreur('Choisissez un couple.');
  // Même prénom, même couple, téléphone déconnecté : la personne revient, elle garde ses points.
  const retour = s.joueurs.find(j => j.equipe === equipe && j.nom.toLowerCase() === nom.toLowerCase() && !j.flux.size);
  if (retour) return retour;
  if (s.joueurs.filter(j => j.equipe === equipe).length >= 2) throw erreur('Ce couple est déjà complet.');
  if (s.joueurs.some(j => j.nom.toLowerCase() === nom.toLowerCase())) throw erreur('Ce prénom est déjà pris.');
  const j = { cle: crypto.randomUUID(), id: crypto.randomBytes(4).toString('hex'), nom, equipe, points: 0, gain: 0, rep: null, flux: new Set() };
  s.joueurs.push(j);
  if (!s.hote) s.hote = j.id;
  return j;
}

// Chaque question a une empreinte courte. Les questions posées sont retenues par la salle et par les
// téléphones et la télé (voir memoire dans toile.js), donc même après un redémarrage ou une nouvelle partie.
const empreinte = q => crypto.createHash('sha1').update(q[0]).digest('base64url').slice(0, 7);
const CONNUES = new Set([...Object.values(THEMES).flatMap(t => t.questions), ...Object.values(DIFFICILES).flat(), ...COUPLE, ...MOTS, ...MOTS_TN].map(empreinte));

// Tire des questions jamais posées ; quand il n'en reste pas assez, complète avec les anciennes et repart de zéro.
function tirer(s, liste, nb) {
  const libres = liste.filter(q => !s.prevues.has(empreinte(q)));
  const neuves = melange(libres.filter(q => !s.vues.has(empreinte(q))));
  const choix = neuves.slice(0, nb);
  if (choix.length < nb) {
    const moins = liste.map(empreinte).filter(e => s.vues.delete(e));
    envoyer(s, 'vues', { plus: [], moins });
    choix.push(...melange(libres.filter(q => !choix.includes(q))).slice(0, nb - choix.length));
  }
  choix.forEach(q => s.prevues.add(empreinte(q)));
  return choix;
}

// Un mot français et un mot tunisien en alternance.
function motADessiner(s, langue) {
  if (langue === 'tn') { const [mot, sens, ar, ...autres] = tirer(s, MOTS_TN, 1)[0]; return { cle: empreinte([mot]), langue, mot, sens, ar, ok: [mot, ...autres] }; }
  const ok = tirer(s, MOTS, 1)[0];
  return { cle: empreinte(ok), langue: 'fr', mot: ok[0], ok };
}
function motsADessiner(s, nb) {
  const d = crypto.randomInt(2);
  return Array.from({ length: nb }, (_, i) => motADessiner(s, (i + d) % 2 ? 'tn' : 'fr'));
}

const partenaire = (s, j) => s.joueurs.find(x => x.equipe === j.equipe && x !== j);
const coupleComplet = s => s.joueurs.some(j => partenaire(s, j));

// Mélangé : on commence par une ou plusieurs questions faciles, puis surtout des difficiles.
function questionsDuTheme(s, t, nb, niveau) {
  const faciles = { facile: nb, mixte: Math.floor(nb / 3), difficile: 0 }[niveau];
  return [...tirer(s, THEMES[t].questions, faciles), ...tirer(s, DIFFICILES[t], nb - faciles)];
}

function demarrer(s, r = s.reglages) {
  s.prevues.clear();
  s.manches = r.themes.map(t => ({ type: 'quiz', nom: THEMES[t].nom, emoji: THEMES[t].emoji, questions: questionsDuTheme(s, t, r.nb, r.niveau) }));
  if (r.couple && coupleComplet(s)) {
    s.manches.push({ type: 'couple', nom: 'Connais-tu ton couple ?', emoji: '💞', questions: tirer(s, COUPLE, Math.max(r.nb, 4)) });
  }
  if (r.dessin) {
    // Un tour par joueur : chacun dessine une fois.
    s.manches.push({ type: 'dessin', nom: 'Dessiner, c’est gagner', emoji: '🎨', questions: motsADessiner(s, Math.min(12, s.joueurs.length)) });
  }
  if (!s.manches.length) throw erreur(r.couple ? 'La manche couple demande au moins un couple complet.' : 'Choisissez au moins un thème.');
  s.joueurs.forEach(j => { j.points = 0; j.gain = 0; j.rep = null; j.dessins = 0; });
  s.m = 0; s.q = -1; s.phase = 'intro';
}

function marquerVue(s, cle) {
  s.vues.add(cle);
  envoyer(s, 'vues', { plus: [cle], moins: [] });
}

function poser(s) {
  const manche = s.manches[s.m];
  const brut = manche.questions[s.q];
  s.joueurs.forEach(j => { j.rep = null; j.gain = 0; });
  if (manche.type === 'quiz') {
    const options = melange(brut.slice(1, 5));
    s.question = { texte: brut[0], options, bonne: options.indexOf(brut[1]), info: brut[5] || '' };
  } else if (manche.type === 'dessin') {
    choisirDessinateur(s);
    s.question = { texte: '', options: [], ...brut, change: false };
    s.lettres = {};
    s.essais = [];
    s.dessin = [];
    envoyer(s, 'dessin', []);
  } else {
    s.question = { texte: brut[0], options: brut.slice(1, 5) };
  }
  marquerVue(s, brut.cle || empreinte(brut));
  s.phase = 'question';
  s.numero++;
  s.duree = { quiz: T_QUIZ, couple: T_COUPLE, dessin: T_DESSIN }[manche.type];
  s.fin = Date.now() + s.duree;
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { corriger(s); diffuser(s); }, s.duree + 400);
}

// Le prochain dessinateur : quelqu'un de connecté qui a le moins dessiné, d'un autre couple que le précédent si possible.
function choisirDessinateur(s) {
  let c = s.joueurs.filter(j => j.flux.size);
  if (!c.length) c = s.joueurs;
  const min = Math.min(...c.map(j => j.dessins || 0));
  c = melange(c.filter(j => (j.dessins || 0) === min));
  const avant = s.joueurs.find(j => j.id === s.dessinateur);
  const j = c.find(x => !avant || x.equipe !== avant.equipe) || c[0];
  j.dessins = (j.dessins || 0) + 1;
  s.dessinateur = j.id;
}

// Événement léger pour le dessin en direct, sans renvoyer tout l'état.
function envoyer(s, nom, donnees, sauf) {
  const d = 'event: ' + nom + '\ndata: ' + JSON.stringify(donnees) + '\n\n';
  s.ecrans.forEach(f => f.write(d));
  s.joueurs.forEach(j => { if (j !== sauf) j.flux.forEach(f => f.write(d)); });
}

const net = t => ' ' + String(t).toLowerCase().replace(/œ/g, 'oe').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(m => !/^(le|la|les|l|un|une|des|du|de|d)$/.test(m)).map(m => m.length > 3 ? m.replace(/[sx]$/, '') : m).join(' ') + ' ';
function distance(a, b) {
  let l = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const n = [i];
    for (let k = 1; k <= b.length; k++) n[k] = Math.min(l[k] + 1, n[k - 1] + 1, l[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
    l = n;
  }
  return l[b.length];
}
// Écriture phonétique : 7amma = hamma, 9ahwa = kahwa, ou = w, lettres doublées ignorées...
const phonetique = t => net(String(t).toLowerCase().replace(/3/g, 'a').replace(/7/g, 'h').replace(/9/g, 'k').replace(/5/g, 'kh').replace(/8/g, 'gh').replace(/2/g, ''))
  .replace(/ (el|il) /g, ' ').replace(/ou|oo|w|o/g, 'u').replace(/q|c(?!h)/g, 'k').replace(/dj/g, 'j').replace(/[eiy]+/g, 'i').replace(/([a-z])\1+/g, '$1');
const arabe = t => String(t).replace(/[^\u0621-\u064A]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/^ال/, '');

// Tolère les accents, les articles et les petites fautes de frappe.
function juger(essai, q) {
  const tn = q.langue === 'tn', forme = tn ? phonetique : net, e = forme(essai);
  if (tn && arabe(essai) && arabe(essai) === arabe(q.ar)) return 'oui';
  if (!e.trim()) return 'non';
  let presque = false;
  for (const mot of q.ok) {
    const m = forme(mot), n = m.trim().length, d = distance(e.trim(), m.trim());
    const marge = n >= 9 ? 2 : n >= 5 ? 1 : 0;
    if (e.includes(m) || d <= marge) return 'oui';
    if (n >= 4 && d <= marge + 1) presque = true;
  }
  if (tn && distance(net(essai).trim(), net(q.sens).trim()) <= (q.sens.length >= 5 ? 1 : 0)) return 'traduire';
  return presque ? 'presque' : 'non';
}

const lettre = c => c.toLowerCase().replace(/œ/g, 'oe').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const indice = s => Array.from(s.question.mot).map(c => !/[\p{L}\d]/u.test(c) || s.lettres[lettre(c)] ? c : '_').join('');

function concerne(s, j) {
  const t = s.manches[s.m].type;
  return t === 'quiz' || (t === 'dessin' ? j.id !== s.dessinateur : !!partenaire(s, j));
}
function aFini(s, j) {
  if (!j.rep) return false;
  if (s.manches[s.m].type === 'dessin') return !!j.rep.trouve;
  return s.manches[s.m].type === 'quiz' || (j.rep.moi != null && j.rep.autre != null);
}
function verifierFin(s) {
  if (s.phase !== 'question') return;
  const attendus = s.joueurs.filter(j => concerne(s, j) && j.flux.size);
  if (attendus.length && attendus.every(j => aFini(s, j))) corriger(s);
}

function corriger(s) {
  if (s.phase !== 'question') return;
  clearTimeout(s.timer);
  const quiz = s.manches[s.m].type === 'quiz';
  const dessin = s.manches[s.m].type === 'dessin';
  for (const j of s.joueurs) {
    j.gain = 0;
    if (dessin) {
      if (j.id === s.dessinateur) j.gain = s.joueurs.some(x => x.rep && x.rep.trouve) ? 500 : 0;
      else if (j.rep) j.gain = (j.rep.lettres || 0) * 100 + (j.rep.trouve ? 1000 + Math.round(50 * Math.max(0, j.rep.reste) / s.duree) * 10 : 0);
    } else if (quiz) {
      if (j.rep && j.rep.choix === s.question.bonne) j.gain = 500 + Math.round(50 * Math.max(0, j.rep.reste) / s.duree) * 10;
    } else {
      const p = partenaire(s, j);
      if (p && j.rep && p.rep && j.rep.autre != null && j.rep.autre === p.rep.moi) j.gain = 1000;
    }
    j.points += j.gain;
  }
  s.phase = 'reponse';
}

function suivant(s) {
  const manche = s.manches[s.m];
  if (s.phase === 'intro') { s.q = 0; poser(s); }
  else if (s.phase === 'reponse') {
    if (s.q + 1 < manche.questions.length) { s.q++; poser(s); }
    else if (s.m + 1 < s.manches.length) { s.m++; s.q = -1; s.phase = 'intro'; }
    else s.phase = 'fin';
  } else if (s.phase === 'fin') {
    s.phase = 'salon';
    s.joueurs.forEach(j => { j.points = 0; j.gain = 0; j.rep = null; });
  }
}

const hoteLa = s => { const h = s.joueurs.find(j => j.id === s.hote); return !!h && h.flux.size > 0; };

function action(s, j, a) {
  const estHote = () => {
    if (s.hote === j.id) return;
    if (hoteLa(s)) throw erreur("Seul l'animateur peut faire ça.");
    s.hote = j.id; // l'animateur a disparu : on reprend la main
  };
  switch (a.type) {
    case 'reglages': {
      estHote();
      if (s.phase !== 'salon') return;
      const r = s.reglages;
      if (Array.isArray(a.themes)) r.themes = Object.keys(THEMES).filter(t => a.themes.includes(t));
      if ([3, 5, 8].includes(a.nb)) r.nb = a.nb;
      if (['facile', 'mixte', 'difficile'].includes(a.niveau)) r.niveau = a.niveau;
      if (typeof a.couple === 'boolean') r.couple = a.couple;
      if (typeof a.dessin === 'boolean') r.dessin = a.dessin;
      return;
    }
    case 'equipe': {
      const e = Number(a.equipe);
      if (s.phase !== 'salon' || !Number.isInteger(e) || e < 0 || e >= NB_EQUIPES || e === j.equipe) return;
      if (s.joueurs.filter(x => x.equipe === e).length >= 2) throw erreur('Ce couple est déjà complet.');
      j.equipe = e;
      return;
    }
    case 'retirer': {
      estHote();
      const x = s.joueurs.find(y => y.id === a.id);
      if (s.phase !== 'salon' || !x || x === j) return;
      s.joueurs = s.joueurs.filter(y => y !== x);
      x.flux.forEach(f => { f.write('event: sorti\ndata: {}\n\n'); f.end(); });
      return;
    }
    case 'partir':
      j.flux.forEach(f => f.end());
      j.flux.clear();
      if (s.phase === 'salon') s.joueurs = s.joueurs.filter(y => y !== j);
      if (!s.joueurs.some(y => y.id === s.hote)) s.hote = s.joueurs.length ? s.joueurs[0].id : null;
      return;
    case 'essaidessin': estHote(); if (s.phase === 'salon') demarrer(s, { themes: [], nb: 3, couple: false, dessin: true }); return;
    case 'passer':
      if (s.phase !== 'question' || a.numero !== s.numero || s.manches[s.m].type !== 'dessin') return;
      if (j.id !== s.dessinateur) estHote();
      corriger(s);
      return;
    case 'arreter':
      estHote();
      clearTimeout(s.timer);
      s.phase = 'salon';
      s.joueurs.forEach(x => { x.points = 0; x.gain = 0; x.rep = null; });
      return;
    case 'demarrer': estHote(); if (s.phase === 'salon') demarrer(s); return;
    case 'suivant':
      estHote();
      // « depuis » évite qu'un double appui saute un écran
      if (s.phase !== 'question' && a.depuis === etape(s)) suivant(s);
      return;
    case 'trait': case 'annuler': case 'effacer': case 'autremot': {
      if (s.phase !== 'question' || a.numero !== s.numero || s.manches[s.m].type !== 'dessin' || j.id !== s.dessinateur) return 'silence';
      if (a.type === 'autremot') {
        if (s.question.change) return 'silence';
        const { langue } = s.question;
        s.question = { texte: '', options: [], ...motADessiner(s, langue === 'tn' ? 'fr' : 'tn'), change: true };
        marquerVue(s, s.question.cle);
        s.lettres = {};
        s.essais = [];
        s.dessin = [];
        envoyer(s, 'dessin', []);
        return;
      }
      if (a.type === 'trait') {
        const p = a.p;
        if (!Array.isArray(p) || !p.length || p.length % 2 || p.length > 400 || !p.every(n => Number.isInteger(n) && n >= 0 && n <= 1000)) return 'silence';
        if (!/^#[0-9a-f]{6}$/.test(a.c) || !(a.w >= 1 && a.w <= 80) || !Number.isInteger(a.id)) return 'silence';
        if (s.dessin.reduce((t, x) => t + x.p.length, 0) > 60000) return 'silence';
        const d = s.dessin[s.dessin.length - 1];
        if (d && d.id === a.id) d.p.push(...p); else s.dessin.push({ id: a.id, c: a.c, w: a.w, p: p.slice() });
        envoyer(s, 'trait', { id: a.id, c: a.c, w: a.w, p }, j);
        return 'silence';
      }
      if (a.type === 'annuler') s.dessin.pop(); else s.dessin = [];
      envoyer(s, 'dessin', s.dessin, j);
      return 'silence';
    }
    case 'deviner': {
      if (s.phase !== 'question' || a.numero !== s.numero || s.manches[s.m].type !== 'dessin' || j.id === s.dessinateur || (j.rep && j.rep.trouve)) return;
      const texte = String(a.texte || '').trim().slice(0, 40);
      if (!texte) return;
      const gagne = () => { j.rep.trouve = true; j.rep.reste = s.fin - Date.now(); corriger(s); return 'oui'; };
      j.rep = j.rep || { lettres: 0, attente: 0 };
      const L = lettre(texte);
      if (/^[A-Z]$/.test(L)) {
        // Une petite pause entre deux lettres, sinon il suffirait de toutes les essayer.
        if (Date.now() < j.rep.attente) return 'attendre';
        if (L in s.lettres) return 'dejavu';
        const bon = Array.from(s.question.mot).some(c => lettre(c) === L);
        s.lettres[L] = bon;
        j.rep.attente = Date.now() + (bon ? 2000 : 5000);
        if (bon) j.rep.lettres++;
        s.essais = [...s.essais, { id: j.id, lettre: L, bon }].slice(-6);
        if (!indice(s).includes('_')) return gagne();
        return bon ? 'lettre' : 'rate';
      }
      const r = juger(texte, s.question);
      if (r === 'oui') return gagne();
      if (r === 'non') s.essais = [...s.essais, { id: j.id, texte }].slice(-6);
      return r;
    }
    case 'repondre': {
      if (s.phase === 'question' && s.manches[s.m].type === 'dessin') return;
      if (s.phase !== 'question' || a.numero !== s.numero || !concerne(s, j)) return;
      const ok = n => Number.isInteger(n) && n >= 0 && n < s.question.options.length;
      if (s.manches[s.m].type === 'quiz') {
        if (j.rep || !ok(a.choix)) return;
        j.rep = { choix: a.choix, reste: s.fin - Date.now() };
      } else {
        j.rep = j.rep || {};
        if (ok(a.moi)) j.rep.moi = a.moi;
        if (ok(a.autre)) j.rep.autre = a.autre;
      }
      verifierFin(s);
      return;
    }
  }
}

const etape = s => [s.phase, s.m, s.q, s.numero].join('-');

// Ce que voit un joueur : jamais la bonne réponse ni les choix des autres avant la correction.
function vue(s, j) {
  const enJeu = s.phase !== 'salon';
  const manche = enJeu ? s.manches[s.m] : null;
  const v = {
    code: s.code, phase: s.phase, etape: etape(s), moi: j.id, equipe: j.equipe,
    hote: s.hote, commande: s.hote === j.id || !hoteLa(s), reglages: s.reglages,
    themes: Object.entries(THEMES).map(([id, t]) => ({ id, nom: t.nom, emoji: t.emoji })),
    joueurs: s.joueurs.map(x => ({
      id: x.id, nom: x.nom, equipe: x.equipe, points: x.points, gain: s.phase === 'reponse' ? x.gain : 0,
      la: x.flux.size > 0, fini: s.phase === 'question' && aFini(s, x),
    })),
  };
  if (manche) v.manche = { type: manche.type, nom: manche.nom, emoji: manche.emoji, no: s.m + 1, total: s.manches.length, q: s.q + 1, nbq: manche.questions.length };
  if (manche && manche.type === 'dessin' && (s.phase === 'question' || s.phase === 'reponse')) {
    v.dessinateur = s.dessinateur;
    v.essais = s.essais;
    v.langue = s.question.langue;
    v.lettres = s.lettres;
    v.indice = s.phase === 'reponse' ? s.question.mot : indice(s);
    if (s.phase === 'reponse' || (j.id && j.id === s.dessinateur)) { v.mot = s.question.mot; v.sens = s.question.sens || ''; v.ar = s.question.ar || ''; v.change = s.question.change; }
  }
  if (s.phase === 'question' || s.phase === 'reponse') {
    v.numero = s.numero;
    v.question = { texte: s.question.texte, options: s.question.options };
    v.rep = j.rep && { trouve: j.rep.trouve, choix: j.rep.choix, moi: j.rep.moi, autre: j.rep.autre };
    v.joue = j.id !== null && concerne(s, j);
    if (s.phase === 'question') { v.reste = Math.max(0, s.fin - Date.now()); v.duree = s.duree; }
    else {
      v.question.bonne = s.question.bonne; v.question.info = s.question.info;
      v.reponses = s.joueurs.map(x => ({ id: x.id, ...(x.rep ? { trouve: x.rep.trouve, choix: x.rep.choix, moi: x.rep.moi, autre: x.rep.autre } : {}) }));
    }
  }
  return v;
}

// L'écran télé ne reçoit que ce qui est public.
const vueTv = s => vue(s, { id: null, equipe: null, rep: null });

function diffuser(s) {
  s.vu = Date.now();
  if (s.ecrans.size) {
    const d = 'data: ' + JSON.stringify(vueTv(s)) + '\n\n';
    s.ecrans.forEach(f => f.write(d));
  }
  for (const j of s.joueurs) {
    if (!j.flux.size) continue;
    const d = 'data: ' + JSON.stringify(vue(s, j)) + '\n\n';
    j.flux.forEach(f => f.write(d));
  }
}

function lireCorps(req) {
  return new Promise((ok, ko) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 12000) { ko(erreur('Requête trop longue.')); req.destroy(); } });
    req.on('end', () => {
      try { const o = JSON.parse(b || '{}'); ok(o && typeof o === 'object' ? o : {}); } catch { ko(erreur('Requête illisible.')); }
    });
    req.on('error', ko);
  });
}

function trouver(code, cle) {
  const s = salles.get(String(code || '').toUpperCase().trim());
  if (!s) throw erreur("Cette partie n'existe pas ou est terminée.");
  if (cle === undefined) return { s };
  const j = s.joueurs.find(x => x.cle === cle);
  if (!j) throw erreur("Vous n'êtes plus dans cette partie.");
  return { s, j };
}

const serveur = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(PAGE);
    }
    if (url.pathname === '/sante') return json(200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/salle') {
      const { s } = trouver(url.searchParams.get('code'));
      return json(200, { code: s.code, actifs: s.joueurs.filter(j => j.flux.size).length, joueurs: s.joueurs.map(j => ({ nom: j.nom, equipe: j.equipe, la: j.flux.size > 0 })) });
    }
    if (req.method === 'GET' && url.pathname === '/flux') {
      const { s, j } = trouver(url.searchParams.get('code'), url.searchParams.get('cle') || '');
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1500\n\n');
      j.flux.add(res);
      res.write('event: dessin\ndata: ' + JSON.stringify(s.dessin) + '\n\n');
      req.on('close', () => { j.flux.delete(res); diffuser(s); });
      return diffuser(s);
    }
    if (req.method === 'GET' && url.pathname === '/tv') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(PAGE_TV);
    }
    if (req.method === 'GET' && url.pathname === '/toile.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(TOILE);
    }
    if (req.method === 'GET' && url.pathname === '/qr') {
      const { s } = trouver(url.searchParams.get('code'));
      const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0];
      const q = qrcode(0, 'M');
      q.addData(proto + '://' + req.headers.host + '/?salle=' + s.code);
      q.make();
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      return res.end(q.createSvgTag({ cellSize: 4, margin: 12, scalable: true }));
    }
    if (req.method === 'GET' && url.pathname === '/flux-tv') {
      const { s } = trouver(url.searchParams.get('code'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1500\n\n');
      s.ecrans.add(res);
      res.write('event: dessin\ndata: ' + JSON.stringify(s.dessin) + '\n\n');
      req.on('close', () => s.ecrans.delete(res));
      return res.write('data: ' + JSON.stringify(vueTv(s)) + '\n\n');
    }
    if (req.method === 'POST' && url.pathname === '/vues') {
      const b = await lireCorps(req);
      const { s } = trouver(b.code);
      if (Array.isArray(b.vues)) b.vues.forEach(e => { if (CONNUES.has(e)) s.vues.add(e); });
      return json(200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/creer-tv') {
      await lireCorps(req);
      return json(200, { code: creerSalle().code });
    }
    if (req.method === 'POST' && url.pathname === '/creer') {
      const b = await lireCorps(req);
      const s = creerSalle();
      try { const j = ajouterJoueur(s, b.nom, b.equipe); return json(200, { code: s.code, cle: j.cle }); }
      catch (e) { salles.delete(s.code); throw e; }
    }
    if (req.method === 'POST' && url.pathname === '/rejoindre') {
      const b = await lireCorps(req);
      const { s } = trouver(b.code);
      const j = ajouterJoueur(s, b.nom, b.equipe);
      diffuser(s);
      return json(200, { code: s.code, cle: j.cle });
    }
    if (req.method === 'POST' && url.pathname === '/action') {
      const b = await lireCorps(req);
      const { s, j } = trouver(b.code, String(b.cle || ''));
      const resultat = action(s, j, b);
      if (resultat !== 'silence') diffuser(s);
      return json(200, { ok: true, resultat });
    }
    json(404, { erreur: 'Page introuvable.' });
  } catch (e) {
    if (!e.client) console.error(e);
    if (!res.headersSent) json(e.client ? 400 : 500, { erreur: e.client ? e.message : 'Petit souci côté serveur, réessayez.' });
  }
});

// Garde les connexions ouvertes et supprime les salles abandonnées.
setInterval(() => { for (const s of salles.values()) { s.ecrans.forEach(f => f.write(': .\n\n')); for (const j of s.joueurs) j.flux.forEach(f => f.write(': .\n\n')); } }, 20000).unref();
setInterval(() => {
  for (const s of salles.values()) {
    const delai = s.joueurs.length ? 6 * 3600e3 : 600e3;
    if (Date.now() - s.vu > delai && !s.ecrans.size && !s.joueurs.some(j => j.flux.size)) { clearTimeout(s.timer); salles.delete(s.code); }
  }
}, 600000).unref();

serveur.listen(PORT, '0.0.0.0', () => console.log('Jeu prêt sur le port ' + PORT));
