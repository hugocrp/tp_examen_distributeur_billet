# Résultats du test de charge

- Date : 2026-12-11T10:09:41.327Z — run `mxitqqvh`
- Événement : 100 places — **300 demandes simultanées** (240 uniques + 60 rejouées), 3 canaux
- Durée totale de la rafale : 882 ms — latence p50 698 ms, p95 870 ms, max 877 ms
- Renvois après erreur réseau (même request_id) : 0

## Places vendues

**100 / 100** (compteur `seats_taken` = 100, 100 lignes en base)

| Canal | Demandes | dont rejouées | Places obtenues | Réponses |
|---|---|---|---|---|
| Site (association) | 100 | 20 | **76** | created: 76, replayed: 20, sold_out: 4 |
| Revendeur A | 100 | 20 | **17** | sold_out: 77, created: 17, replayed: 6 |
| Revendeur B | 100 | 20 | **7** | sold_out: 90, created: 7, replayed: 3 |
| **Total** | 300 | 60 | **100** | |

## Billets

100 billets prêts / 100 créés, en 3.2 s après confirmation (OpenFaaS asynchrone).

## Vérifications

- ✅ exactement 100 places vendues (réservations actives)
- ✅ compteur seats_taken = 100 = capacité
- ✅ aucun doublon (canal, request_id) en base
- ✅ les demandes rejouées ont reçu la même réservation
- ✅ au plus une place par participant
- ✅ aucune demande en échec final (après renvoi éventuel)
- ✅ 100 billets générés (un par vente, aucun en double)

Légende des réponses : `created` = place obtenue ; `replayed` = demande rejouée reconnue (même réservation renvoyée, aucune place en plus) ; `sold_out` = complet.

Détail de chaque requête : `loadtest/runs/2026-12-11T10-09-41-327Z.json`
