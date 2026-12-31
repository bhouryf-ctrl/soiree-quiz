// Dessin partagé entre les téléphones et la télé. Écrit simplement pour les vieux navigateurs de télé.
// Un trait : { id, c: couleur, w: épaisseur, p: [x1, y1, x2, y2, ...] }, coordonnées de 0 à 1000 (x) et 0 à 750 (y).
function Toile() {
  var el = document.createElement('canvas'), g = el.getContext('2d'), traits = [];
  el.width = 1200; el.height = 900; el.className = 'toile';
  var K = 1.2;
  function fond() { g.fillStyle = '#fff'; g.fillRect(0, 0, 1200, 900); }
  function tracer(t, depuis) {
    var p = t.p, i = Math.max(0, depuis - 2);
    g.strokeStyle = t.c; g.lineWidth = t.w * K; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(p[i] * K, p[i + 1] * K);
    if (p.length - i <= 2) g.lineTo(p[i] * K + 0.1, p[i + 1] * K);
    for (i += 2; i < p.length; i += 2) g.lineTo(p[i] * K, p[i + 1] * K);
    g.stroke();
  }
  fond();
  return {
    el: el,
    tout: function (liste) { traits = liste; fond(); traits.forEach(function (t) { tracer(t, 0); }); },
    ajouter: function (t) {
      var d = traits[traits.length - 1];
      if (d && d.id === t.id) { var n = d.p.length; d.p = d.p.concat(t.p); tracer(d, n); }
      else { traits.push({ id: t.id, c: t.c, w: t.w, p: t.p.slice() }); tracer(t, 0); }
    },
    annuler: function () { this.tout(traits.slice(0, -1)); }
  };
}

// Retient sur l'appareil les questions déjà posées, et les redonne au serveur à chaque connexion.
var memoire = {
  lire: function () { try { return JSON.parse(localStorage.getItem('vues')) || []; } catch (e) { return []; } },
  noter: function (d) {
    var l = memoire.lire().filter(function (e) { return d.moins.indexOf(e) < 0 && d.plus.indexOf(e) < 0; }).concat(d.plus);
    try { localStorage.setItem('vues', JSON.stringify(l)); } catch (e) {}
  },
  brancher: function (flux, code) {
    flux.addEventListener('vues', function (e) { memoire.noter(JSON.parse(e.data)); });
    flux.addEventListener('open', function () {
      var l = memoire.lire();
      if (l.length) fetch('/vues', { method: 'POST', body: JSON.stringify({ code: code, vues: l }) }).catch(function () {});
    });
  }
};
