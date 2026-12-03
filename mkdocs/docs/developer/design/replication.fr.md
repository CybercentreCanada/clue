# Conception de la réplication

Ce document décrit la conception de la fonctionnalité de réplication côté client dans Clue, qui permet des capacités hors ligne en priorité ainsi que la synchronisation en temps réel des données utilisateur (plus précisément les Sélecteurs) entre l'interface utilisateur et le serveur.

## Vue d'ensemble

Le système de réplication est conçu pour prendre en charge [RxDB](https://rxdb.info/) (Reactive Database) s'exécutant dans l'interface utilisateur. Il utilise un protocole de réplication personnalisé via HTTP, en interagissant avec l'API Clue pour pousser des modifications, récupérer des mises à jour et écouter des événements en temps réel.

## Architecture

Le système implique les composants suivants :

* **Interface utilisateur (RxDB)** : Gère la base de données locale et prend en charge le protocole de réplication.
* **API Clue** : Expose des points de terminaison pour la synchronisation (`/sync`).
* **MongoDB** : Sert de magasin de données faisant autorité pour les sélecteurs utilisateur.
* **Redis** : Utilisé pour le Pub/Sub afin de diffuser les modifications aux clients connectés via les événements envoyés par le serveur (SSE).

### Interaction entre les composants

```mermaid
graph TD
    subgraph Client
        UI[Interface Clue / RxDB]
    end

    subgraph Serveur
        API[API Clue]
        Mongo[(MongoDB)]
        Redis[(Redis)]
    end

    %% Flux de poussée
    UI -- "Poussée (POST /sync)" --> API
    API -- "Insertion/Mise à jour" --> Mongo
    API -- "Publication d'événement" --> Redis

    %% Flux de récupération
    UI -- "Récupération (GET /sync)" --> API
    API -- "Requête de modifications" --> Mongo

    %% Flux de diffusion
    UI -- "Diffusion (GET /sync/stream)" --> API
    Redis -- "Message" --> API
    API -- "Mise à jour SSE" --> UI
```

## Modèle de données

La réplication porte principalement sur les entités `SelectorDocument` stockées dans des collections par utilisateur dans MongoDB (par ex. `{username}-selectors`).

Champs clés pour la réplication :

* `id` : UUID unique.
* `updated_at` : Horodatage (initialement en secondes depuis l'époque) utilisé pour la résolution de conflits et les
  points de contrôle; il peut être avancé au-delà de l'heure réelle pour préserver leur ordre.
* `_deleted` : Indicateur de suppression logique (mappé sur `deleted` dans le modèle).

### Expiration et rétention

Les sélecteurs répliqués expirés sont supprimés logiquement plutôt que retirés de MongoDB. Une opération de nettoyage
s'exécute chaque minute lorsque la réplication est activée, et les récupérations traitent également les documents
expirés. Les marqueurs de suppression reçoivent un point de contrôle plus récent que les documents existants afin que
les répliques hors ligne puissent les récupérer lors de leur prochaine synchronisation. Les notifications d'expiration
demandent une resynchronisation aux clients connectés; les notifications échouées sont réessayées lors d'un nettoyage
ultérieur. Les sélecteurs sans expiration ou dont l'expiration est future restent actifs. Les marqueurs de suppression
sont conservés pour les répliques hors ligne.

Lorsque la réplication est activée, l'API attribue un `updated_at` plus récent lorsqu'un horodatage envoyé se trouve
derrière le point de contrôle actuel de la collection. Elle retourne l'état enregistré comme conflit pour que RxDB adopte
l'horodatage attribué par le serveur.

## Points de terminaison de l'API

Le blueprint `clue.api.v1.sync` fournit les points de terminaison suivants :

* **`GET /api/v1/sync/<collection>` (Récupération)** : Récupère les documents modifiés depuis un point de contrôle `updated_at` donné.
* **`POST /api/v1/sync/<collection>` (Poussée)** : Accepte un lot de modifications (`ChangeRow`). Gère la détection de conflits en comparant l'état supposé du client (`assumed_master_state`) avec l'état actuel du serveur.
* **`GET /api/v1/sync/<collection>/stream`** : Fournit un flux d'événements envoyés par le serveur (SSE). S'abonne à un canal Redis (`{username}-selectors`) pour transmettre les mises à jour en temps réel au client.

## Résolution de conflits

La résolution de conflits a lieu lors de l'opération de **Poussée** :

1. Le client envoie le `new_document_state` et le `assumed_master_state`.
2. Le serveur vérifie si le document existe dans MongoDB.
3. Si le document existe et que son horodatage `updated_at` diffère du `assumed_master_state` fourni par le client, un conflit est détecté.
4. Le serveur retourne le document serveur actuel en tant que conflit.
5. RxDB côté client gère la logique de résolution de conflits.

## Services back-end

### Service Mongo (`clue.services.mongo_service`)

Gère les interactions directes avec MongoDB. Il est responsable de :

* L'initialisation des collections par utilisateur avec validation de schéma.
* L'exécution des requêtes de récupération.
* L'exécution des mises à jour de poussée et la détection de conflits.
* La publication d'événements dans Redis après des mises à jour réussies.

### Redis

Utilisé pour le flux d'événements afin de notifier les clients actifs des modifications effectuées par d'autres sessions ou appareils. Le `mongo_service` publie un `PublishEvent` (contenant les nouveaux documents et le point de contrôle) dans le canal Redis spécifique à l'utilisateur.
