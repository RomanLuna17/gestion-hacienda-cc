import { describe, expect, it } from "vitest";
import {
  enabledStatus,
  protectManagedAccount,
  validateEmployeePermissions,
  validateRole,
} from "../src/index.js";

describe("política administración de usuarios", () => {
  it("solo ADMIN o EMPLEADO", () => {
    expect(validateRole("ADMIN")).toBe("ADMIN");
    expect(validateRole("EMPLEADO")).toBe("EMPLEADO");
    for (const role of ["LECTOR", "OWNER", "admin", null])
      expect(() => validateRole(role)).toThrow();
  });
  it("permisos positivos canónicos y denegación de reservados/duplicados", () => {
    expect(
      validateEmployeePermissions("EMPLEADO", [
        "payments.confirm",
        "clients.read",
      ]),
    ).toEqual(["clients.read", "payments.confirm"]);
    expect(validateEmployeePermissions("EMPLEADO", [])).toEqual([]);
    for (const codes of [
      ["users.manage"],
      ["owner.transfer"],
      ["unknown"],
      ["clients.read", "clients.read"],
      null,
      [false],
    ]) {
      expect(() => validateEmployeePermissions("EMPLEADO", codes)).toThrow();
    }
    expect(validateEmployeePermissions("ADMIN", [])).toEqual([]);
    expect(() =>
      validateEmployeePermissions("ADMIN", ["clients.read"]),
    ).toThrow();
  });
  it("titular protegido y no autoadministración genérica", () => {
    expect(() =>
      protectManagedAccount("actor", { id: "owner", isOwner: true }),
    ).toThrow("PROTECTED_ACCOUNT");
    expect(() =>
      protectManagedAccount("actor", { id: "actor", isOwner: false }),
    ).toThrow("SELF_MANAGEMENT_FORBIDDEN");
    expect(() =>
      protectManagedAccount("actor", { id: "other", isOwner: false }),
    ).not.toThrow();
  });
  it("reactivación inmediata; invitado sin contraseña vuelve a invitado", () => {
    expect(enabledStatus("DISABLED", true)).toBe("ACTIVE");
    expect(enabledStatus("DISABLED", false)).toBe("INVITED");
    expect(() => enabledStatus("ACTIVE", true)).toThrow("INVALID_USER_STATE");
  });
});
