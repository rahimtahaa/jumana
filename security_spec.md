# CineMax Firestore Security Specification

## 1. Data Invariants
1. **User & PII Isolation**: A user document in `/users/{userId}` can only be read by its owner (`request.auth.uid == userId`) or a verified admin. Email PII is stored exclusively in `/users/{userId}/private/info` and is readable/writable only by the verified owner or verified admin.
2. **No Self-Privilege Escalation**: During user registration, `role` must strictly be `'user'` and `isBanned` must be `false`. Non-admins cannot alter `role` or `isBanned` on update.
3. **Catalog & Provider Integrity**: Public catalog collections (`/movies`, `/series`, `/seasons`, `/episodes`, `/categories`, `/featuredContent`, `/videoSources`, `/systemSettings`) are readable for storefront rendering, while all mutations (`create`, `update`, `delete`) require verified `isAdmin()`.
4. **Master Gate on Relational Child Writes**: Creating a `season` requires `exists(/databases/$(database)/documents/series/$(incoming().seriesId))`. Creating an `episode` requires both the parent `series` and `season` documents to exist. Creating a `videoSource` requires the target `providerId` and target `movie` or `episode` document to exist.
5. **Owner-Scoped Watch History & Favorites**: Documents in `/watchHistory/{historyId}` and `/favorites/{favoriteId}` must have `userId == request.auth.uid` on create, keep `userId` immutable on update, and enforce `resource.data.userId == request.auth.uid || isAdmin()` on `get` and `list` (never blanket `isSignedIn()` list).
6. **Temporal Integrity**: `createdAt`, `updatedAt`, `addedAt`, `watchedAt`, `lastCheckedAt` timestamps must match `request.time`.
7. **Admin Provider Protection**: `/videoProviders` is strictly readable and writable by verified `isAdmin()` only.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Role Escalation**: User creates `/users/{uid}` with `{"role": "admin", "isBanned": false, ...}`. Expected: `PERMISSION_DENIED`.
2. **Unverified Admin Spoof**: Token with `email: "tbmtradingqatar@gmail.com"` and `email_verified: false` attempts to write `/movies/{id}`. Expected: `PERMISSION_DENIED`.
3. **Cross-User PII Read**: Authenticated user A reads `/users/{userB}/private/info`. Expected: `PERMISSION_DENIED`.
4. **Shadow Field Injection on Favorite**: User adds `{"isVerified": true}` to `/favorites/{id}`. Expected: `PERMISSION_DENIED`.
5. **Blanket List Scrape on WatchHistory**: User lists `/watchHistory` without filtering `where('userId', '==', uid)`. Expected: `PERMISSION_DENIED`.
6. **Impersonated WatchHistory Create**: User A creates `/watchHistory/{id}` with `userId: userB`. Expected: `PERMISSION_DENIED`.
7. **Orphan Episode Creation**: Admin attempts to create an episode referencing a non-existent `seasonId`. Expected: `PERMISSION_DENIED`.
8. **Path ID Poisoning**: User attempts to create `/favorites/invalid$id!with*bad#chars`. Expected: `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: User creates `/favorites/{id}` with backdated `addedAt` not equal to `request.time`. Expected: `PERMISSION_DENIED`.
10. **Non-Admin VideoProvider Read**: Regular user reads `/videoProviders/{id}`. Expected: `PERMISSION_DENIED`.
11. **Non-Admin Catalog Tampering**: Regular user updates `/movies/{id}` `status` to `'Available'`. Expected: `PERMISSION_DENIED`.
12. **Banned User Self-Unban**: Banned user updates `/users/{uid}` setting `isBanned: false`. Expected: `PERMISSION_DENIED`.
