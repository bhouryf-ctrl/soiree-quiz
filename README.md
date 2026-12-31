# La Soirée Quiz

Quiz de soirée pour couples (jusqu'à 6 couples), chacun sur son téléphone.

## Mettre en ligne sur Render

1. Sur GitHub, créez un dépôt et déposez-y tous les fichiers de ce dossier, à la racine.
2. Sur Render : **New > Blueprint**, puis choisissez ce dépôt. Le fichier `render.yaml` règle tout.
3. Ouvrez l'adresse en `.onrender.com` donnée par Render et créez une partie.

Sans Blueprint : **New > Web Service**, commande de build `npm install`, commande de démarrage `npm start`.

## Le soir même, avec la télé

1. Sur la télé, ouvrez le navigateur Internet et tapez l'adresse du site suivie de `/tv`.
2. Chacun scanne le QR code, met son prénom et choisit son couple.
3. La première personne qui rejoint est l'animateur : elle règle les manches et passe les questions depuis son téléphone.

Le QR code reste affiché avec chaque question. Un seul scan suffit pour toute la soirée ; si un téléphone se perd, il suffit de rescanner.
Si le navigateur de la télé pose problème, branchez un ordinateur en HDMI et ouvrez la même adresse `/tv`.

Temps pour répondre : 20 secondes (45 pour la manche couple, 90 pour un dessin). Pour changer, ajoutez `TEMPS_QUIZ`, `TEMPS_COUPLE` ou `TEMPS_DESSIN` dans les variables d'environnement Render.

## Bon à savoir

- Avec l'offre gratuite, le site s'endort quand personne ne l'utilise. Ouvrez-le un peu avant la soirée.
- Les parties sont gardées en mémoire : un redéploiement ou un redémarrage efface la partie en cours.
- Lancez une seule instance du service.

## Ajouter des questions

Les questions faciles sont dans `questions.js`, les difficiles dans `questions-difficiles.js`. La bonne réponse s'écrit toujours en premier, le jeu mélange l'ordre. Les mots à dessiner sont à la fin du même fichier.

## Essayer sur son ordinateur

`npm install`, `npm start`, puis ouvrez http://localhost:3000
