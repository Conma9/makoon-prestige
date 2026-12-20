# Site Makoon Prestige

Site vitrine de la boutique Makoon Prestige (Dokui Olympe, Abidjan).
Les clientes parcourent le catalogue et envoient leur commande sur WhatsApp (+225 07 69 72 96 27).

## Fichiers

- `index.html` : le site
- `catalogue.json` : la liste des articles (vide au départ)
- `images/` : les photos des articles
- `render.yaml` : la configuration pour Render

## Mettre en ligne sur Render

1. Créez un compte gratuit sur https://github.com, puis un nouveau dépôt (repository) nommé `makoon-prestige`.
2. Dans le dépôt, cliquez sur « Add file » > « Upload files » et déposez tout le contenu de ce dossier
   (index.html, catalogue.json, render.yaml, README.md et le dossier images). Validez avec « Commit changes ».
3. Créez un compte sur https://render.com (connexion avec GitHub).
4. Cliquez sur « New » > « Static Site », choisissez le dépôt `makoon-prestige`.
5. Laissez « Build Command » vide et mettez `./` dans « Publish Directory ». Cliquez sur « Create Static Site ».
6. Après une minute, le site est en ligne à une adresse du type `https://makoon-prestige.onrender.com`.

Le plan gratuit de Render suffit pour un site statique.

## Mettre à jour le catalogue

Remplacez `catalogue.json` (et ajoutez les photos dans `images/`) sur GitHub : Render remet le site à jour tout seul en une minute.

Format d'un article :

```json
{"id":"a1","nom":"Escarpin verni","couleur":"Noir","categorie":"Chaussures","public":"Femme",
 "taille":"38","prix":25000,"dispo":true,"photo":"images/escarpin-noir.jpg"}
```

Catégories : Sacs, Vêtements, Chaussures, Bijoux, Sous-vêtements, Accessoires.
Public : Femme, Homme, Garçon, Fille. Une ligne par taille ; les tailles d'un même modèle sont regroupées sur le site.

## Nom de domaine (facultatif)

Dans Render : Settings > Custom Domains, ajoutez par exemple `www.makoonprestige.com`
et suivez les instructions DNS de votre fournisseur de domaine.
