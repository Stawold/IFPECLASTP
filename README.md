# IFPECLASTP

Mini-jeu de thèmes en direct : **ne dis surtout pas la même chose que les autres.**
Trois pages : `/regie` (animateur), `/show` (écran géant), `/play` (téléphones, via QR code).

## Lancer en local
    npm install
    npm start        # http://localhost:3000
    npm test         # simulation d'une partie complète (10 joueurs)

1. Ouvre `/regie` : une salle est créée (code à 4 lettres). Clique « Ouvrir le show » (écran/projecteur).
2. Les joueurs scannent le QR code du show, choisissent un pseudo et une couleur.
3. La régie écrit un thème, choisit le nombre de tours (2 à 10) et le chrono (30 s par défaut), puis « Afficher le thème » et « Lancer le chrono ».
4. Fin du chrono : « Révéler » les réponses, cliquer sur les joueurs au même nom (rouge = éliminé) ou « Marquer doublons », puis « Valider le tour ».
5. Jusqu'à 8 thèmes. Ambiance visuelle : Néon arcade. Le meilleur : cadre doré + couronne. Le dernier : cadre noir + crâne.

## Règles de points
Un thème = plusieurs tours. À chaque tour validé, chaque survivant gagne **100 pts × nombre total de joueurs éliminés depuis le début du thème**.
Exemple : 10 joueurs, 1 éliminé au tour 1 -> les 9 survivants +100 ; 7 éliminés au tour 2 (8 au total) -> les 2 survivants +800.
Un mot déjà dit à un tour précédent du même thème (par n'importe quel joueur) est signalé « déjà dit » et se marque en rouge comme un doublon.
Le thème s'arrête quand il reste 1 joueur (ou 0) ou que tous les tours sont joués.

## Déploiement (Render)
Le jeu a besoin d'un serveur WebSocket permanent : Render convient (Netlify seul ne suffit pas, Supabase n'est pas nécessaire).
Render -> New -> Blueprint -> choisir ce dépôt (`render.yaml` fourni). L'état des parties est en mémoire :
sur l'offre gratuite le service s'endort après ~15 min d'inactivité, ouvre le site quelques minutes avant la partie.
