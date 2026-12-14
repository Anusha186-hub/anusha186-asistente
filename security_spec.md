# Firestore Security Specification

## 1. Data Invariants
1. **Default-Deny Catch-All**: Every path not explicitly matched is denied for all reads and writes.
2. **Verified Identity Gate**: All writes and reads require `request.auth != null` AND verified identity (`request.auth.token.email_verified == true || request.auth.token.firebase.sign_in_provider == 'phone'`).
3. **Strict PII Isolation**: `users/{userId}` contains `email` and `phoneNumber` and is strictly restricted to `request.auth.uid == userId` for `get`, `create`, `update`, and `delete` (`list` on `/users` is explicitly denied).
4. **Master Gate on Subcollections**: `/users/{userId}/travelEntries/{entryId}` requires the parent `/users/{userId}` document to exist (`exists(...)`), and enforces `ownerId == request.auth.uid == userId`.
5. **Anti-Update-Gap & Strict Keys**: Every create enforces `hasAll` + `hasOnly`, and every update routes through `isValid[Entity]` plus `affectedKeys().hasOnly(...)` with immutable `uid`, `ownerId`, and `createdAt`.
6. **Temporal Integrity**: `createdAt` must equal `request.time` on create and remain unchanged on update; `updatedAt` must equal `request.time` on both create and update.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/userA`.
2. Cross-user `get` on `/users/userB` while authenticated as `userA`.
3. Collection-wide `list` query on `/users` to scrape PII.
4. Create `/users/userA` with unverified email (`email_verified: false` and password provider).
5. Create `/users/userA` with mismatched `uid: "userB"`.
6. Create `/users/userA` with a ghost privilege field `isAdmin: true` or `role: "admin"`.
7. Create `/users/userA` with oversized `displayName` (> 120 chars).
8. Update `/users/userA` attempting to mutate immutable `createdAt` or `uid`.
9. Update `/users/userA` with a client-forged `updatedAt` not equal to `request.time`.
10. Create `/users/userA/travelEntries/entry1` with invalid document ID containing `$` or > 128 chars.
11. Create `/users/userA/travelEntries/entry1` when parent `/users/userA` does not exist (orphaned write).
12. List `/users/userB/travelEntries` while signed in as `userA` or without owner matching `request.auth.uid`.
