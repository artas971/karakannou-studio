# Catalogue de démonstration KarakAnnou

Huit instrumentaux originaux et leurs paroles originales ont été créés pour tester le lecteur, la synchronisation des paroles, les favoris et les accès Premium.

Ils sont fabriqués localement par `scripts/generate-demo.py`, avec uniquement la bibliothèque standard de Python : synthèse additive de claviers, basses et mélodies, puis synthèse de percussions. Aucun enregistrement, échantillon, texte ou morceau tiers n'est téléchargé ou repris. L'artiste fictif affiché est **Studio KarakAnnou**. Les titres et les paroles sont des contenus de démonstration, pas un catalogue d'artistes commerciaux.

| # | Titre | Genre | Durée | Accès |
|---|---|---|---|---|
| 01 | Nuit électrique | Electro | 1:14 | Libre |
| 02 | Sous les étoiles | Zouk | 1:16 | Libre |
| 03 | Les jours dorés | Pop | 1:10 | Premium |
| 04 | À contretemps | Soul | 1:18 | Premium |
| 05 | Bleu lagon | Zouk | 1:14 | Premium |
| 06 | On danse encore | Pop | 1:06 | Premium |
| 07 | Minuit solaire | Electro | 1:04 | Premium |
| 08 | L’écho de nos voix | Soul | 1:16 | Premium |

Les paroles sont synchronisées par ligne, avec une introduction instrumentale. Il n'y a pas de voix enregistrée : les utilisateurs chantent eux-mêmes. Les mélodies de synthèse servent de guide instrumental. Le placement temporel est une grille de démonstration ; ce ne sont pas des transcriptions de performances vocales.

## Régénérer

À la racine du dossier local :

```powershell
python scripts/generate-demo.py
```

La commande produit :

- `karakanou-studio/data/demo-songs.json` : catalogue et paroles utilisés par la commande d'initialisation de la base ;
- `karakanou-studio/var/media/demo-01.wav` à `demo-08.wav` : audio protégé, hors dossier public ;
- `karakanou-studio/data/demo-audio-validation.json` : dimensions, durées, taille et niveaux contrôlés pour chaque fichier.

Format : WAV PCM, mono, 22 050 Hz, 16 bits. Le générateur vérifie le nombre d'échantillons, le taux, le nombre de canaux et le niveau moyen. Les pistes sont normalisées à une crête maximale de −1,11 dBFS avec fondu d'entrée et de sortie. La génération est déterministe et ne nécessite pas de paquet Python supplémentaire.

Les futurs morceaux commerciaux devront provenir de sources et accords de diffusion adaptés au service. Ils ne sont pas inclus dans cette livraison locale.
