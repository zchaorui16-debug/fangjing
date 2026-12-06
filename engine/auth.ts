export interface Principal {
  ownerId: string;
  subjects: string[];
  admin: boolean;
}
export interface IdentityAdapter {
  verify(token: string): Principal | undefined;
}

/** Explicitly simulated credentials. Replace this adapter before real deployment. */
export const mockIdentity: IdentityAdapter = {
  verify(token) {
    if (token === "mock-admin-local")
      return {
        ownerId: "local-admin",
        subjects: [
          "user:linyu",
          "ai:echo",
          "participant:chen",
          "participant:yao",
        ],
        admin: true,
      };
    if (token === "mock-owner-a")
      return {
        ownerId: "owner-a",
        subjects: ["user:linyu", "ai:echo"],
        admin: false,
      };
    if (token === "mock-owner-b")
      return {
        ownerId: "owner-b",
        subjects: ["user:other", "ai:other"],
        admin: false,
      };
    return undefined;
  },
};
export function authenticate(
  header: string | undefined,
  adapter = mockIdentity,
): Principal {
  const principal = adapter.verify(
    header?.startsWith("Bearer ") ? header.slice(7) : "",
  );
  if (!principal)
    throw Object.assign(new Error("A valid test identity is required"), {
      status: 401,
    });
  return principal;
}
export function requireAdmin(principal: Principal) {
  if (!principal.admin)
    throw Object.assign(new Error("Administrative test permission required"), {
      status: 403,
    });
}
export function requireSubject(principal: Principal, subjectId: string) {
  if (!principal.admin && !principal.subjects.includes(subjectId))
    throw Object.assign(new Error("Subject is outside the authorized scope"), {
      status: 403,
    });
}
