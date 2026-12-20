# Makoon Prestige — gestion de boutique et site clients

Un seul service Render qui contient :

- **le site des clientes** à l'adresse principale (`https://votre-adresse.onrender.com/`) : catalogue en direct, panier, commande envoyée sur WhatsApp (+225 07 69 72 96 27) et enregistrée dans l'application ;
- **l'application de gestion** à `/gestion` : ventes, caisse, stock avec photos, commandes, analyse du chiffre d'affaires, comptabilité, équipe avec identifiants et niveaux d'accès.

Les données (articles, ventes, photos, comptes) sont dans une base PostgreSQL Render.

## Mise en ligne (une seule fois)

1. **GitHub** : créez un compte sur https://github.com puis un dépôt **privé** nommé `makoon-prestige`.
   Cliquez sur « uploading an existing file » et déposez tout le contenu de ce dossier
   (`server.js`, `package.json`, `render.yaml`, `README.md`, `.gitignore` et le dossier `public`). Cliquez sur « Commit changes ».
2. **Render** : créez un compte sur https://render.com en vous connectant avec GitHub, et ajoutez un moyen de paiement.
3. Cliquez sur **New → Blueprint**, choisissez le dépôt `makoon-prestige`, puis **Apply**.
   Render crée tout seul la base de données et le service web (3 à 5 minutes).
4. Ouvrez `https://<votre-adresse>.onrender.com/gestion` : la première fois, l'application vous demande de **créer le compte du propriétaire** (votre nom, identifiant, mot de passe). Faites-le tout de suite.
5. Dans l'onglet **Équipe**, ajoutez votre épouse et les vendeuses avec leur niveau d'accès. L'application affiche l'identifiant et le mot de passe à leur donner.

## Coûts

Le fichier `render.yaml` choisit les plus petites offres **payantes** (service toujours allumé, base de données conservée).
Pour un simple essai, vous pouvez remplacer les deux `plan:` par `free`, mais attention :
le service gratuit s'endort après 15 minutes sans visite (environ une minute pour se réveiller)
et **la base gratuite est supprimée au bout de 30 jours** (+14 jours de grâce). Ne l'utilisez pas pour la vraie caisse.

## Nom de domaine (facultatif)

Dans Render : votre service → Settings → Custom Domains, par exemple `www.makoonprestige.com`.

## Mises à jour

Remplacez les fichiers sur GitHub : Render redéploie automatiquement. Les données restent dans la base.

## Sécurité

- Mots de passe chiffrés (scrypt), sessions de 30 jours, déconnexion forcée quand un compte est bloqué ou son mot de passe changé.
- Les droits sont vérifiés par le serveur : une vendeuse ne voit ni les prix d'achat, ni la comptabilité, ni l'équipe.
- Une vente est refusée si le stock est insuffisant, même si deux personnes encaissent en même temps.

## Lancer en local (développeurs)

```
npm install
DATABASE_URL=postgres://user@localhost:5432/makoon SESSION_SECRET=un-secret npm start
```
