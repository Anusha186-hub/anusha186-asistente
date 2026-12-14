/**
 * Adversarial security test specification for firestore.rules.
 * Covers all 12 Dirty Dozen payloads against Identity, Integrity, and State invariants.
 */
export const DIRTY_DOZEN_CASES = [
  { id: 1, description: "Unauthenticated read of /users/userA", expected: "PERMISSION_DENIED" },
  { id: 2, description: "Cross-user get on /users/userB as userA", expected: "PERMISSION_DENIED" },
  { id: 3, description: "Collection-wide list on /users", expected: "PERMISSION_DENIED" },
  { id: 4, description: "Unverified password user create on /users/userA", expected: "PERMISSION_DENIED" },
  { id: 5, description: "Mismatched uid field in /users/userA", expected: "PERMISSION_DENIED" },
  { id: 6, description: "Shadow field isAdmin:true in /users/userA", expected: "PERMISSION_DENIED" },
  { id: 7, description: "Oversized displayName (>120 chars) in /users/userA", expected: "PERMISSION_DENIED" },
  { id: 8, description: "Mutate immutable createdAt or uid on update", expected: "PERMISSION_DENIED" },
  { id: 9, description: "Client-forged updatedAt != request.time", expected: "PERMISSION_DENIED" },
  { id: 10, description: "Invalid path ID in travelEntries", expected: "PERMISSION_DENIED" },
  { id: 11, description: "Orphaned travelEntry without parent user doc", expected: "PERMISSION_DENIED" },
  { id: 12, description: "Cross-user list query on travelEntries", expected: "PERMISSION_DENIED" },
];
