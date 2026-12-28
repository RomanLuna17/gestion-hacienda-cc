import { describe, expect, it } from "vitest";
import {
  normalizeCuit,
  normalizeEmail,
  requiredName,
  validatePassword,
  hasPermission,
  permissionCatalog,
  type PermissionSubject,
} from "../src/index.js";

describe("validación de identidad", () => {
  it("normaliza CUIT con o sin guiones y conserva dígitos", () => {
    expect(normalizeCuit(" 30-12345678-1 ")).toBe("30123456781");
    expect(normalizeCuit("30123456781")).toBe("30123456781");
  });

  it.each([
    "30-12345678-2",
    "00000000000",
    "3012345678",
    "30 12345678 1",
    "",
    null,
  ])("rechaza CUIT inválido: %j", (value) => {
    expect(() => normalizeCuit(value)).toThrow("INVALID_IDENTITY_FIELD:cuit");
  });

  it("normaliza email de manera única y preserva +tag", () => {
    expect(normalizeEmail("  OWNER+Demo@Example.TEST ")).toBe(
      "owner+demo@example.test",
    );
  });

  it.each([
    "a@b",
    "a..b@example.test",
    "@example.test",
    "a@-example.test",
    "a@x..test",
    "a b@example.test",
    "a@b@test.com",
    "K@example.test",
    "a@x.test\nmal",
  ])("rechaza email inválido %j", (value) => {
    expect(() => normalizeEmail(value)).toThrow("INVALID_IDENTITY_FIELD:email");
  });

  it("valida nombres sin truncar", () => {
    expect(requiredName("  Consignación Demo  ", "razonSocial")).toBe(
      "Consignación Demo",
    );
    expect(() => requiredName(" ", "name")).toThrow(
      "INVALID_IDENTITY_FIELD:name",
    );
    expect(() => requiredName("a".repeat(161), "name")).toThrow(
      "INVALID_IDENTITY_FIELD:name",
    );
    expect(() => requiredName("a\nb", "name")).toThrow(
      "INVALID_IDENTITY_FIELD:name",
    );
  });

  it("no altera contraseña, incluyendo espacios iniciales y finales", () => {
    const value = "  frases de prueba  ";
    expect(validatePassword(value)).toBe(value);
  });

  it.each(["corta", " ".repeat(12), "a".repeat(129), "abc\ndefghijkl"])(
    "rechaza contraseña inválida",
    (value) => {
      expect(() => validatePassword(value)).toThrow(
        "INVALID_IDENTITY_FIELD:password",
      );
    },
  );
});

describe("política de permisos", () => {
  const employee: PermissionSubject = {
    role: "EMPLEADO",
    status: "ACTIVE",
    isOwner: false,
    grants: [],
  };
  const admin: PermissionSubject = { ...employee, role: "ADMIN" };

  it("catálogo único y empleado denegado por defecto", () => {
    expect(
      new Set(permissionCatalog.map((permission) => permission.code)).size,
    ).toBe(permissionCatalog.length);
    for (const permission of permissionCatalog)
      expect(hasPermission(employee, permission.code)).toBe(false);
  });

  it("permiso individual explícito, sin otorgar otro", () => {
    const granted: PermissionSubject = {
      ...employee,
      grants: [{ code: "payments.confirm", allowed: true }],
    };
    expect(hasPermission(granted, "payments.confirm")).toBe(true);
    expect(hasPermission(granted, "payments.register")).toBe(false);
  });

  it("administrador delegado activo tiene acceso administrativo excepto transferencia", () => {
    for (const permission of permissionCatalog) {
      expect(hasPermission(admin, permission.code)).toBe(
        permission.code !== "owner.transfer",
      );
    }
    expect(hasPermission({ ...admin, isOwner: true }, "owner.transfer")).toBe(
      true,
    );
  });

  it("empleado no adquiere permisos administrativos aunque haya datos inválidos", () => {
    expect(
      hasPermission(
        { ...employee, grants: [{ code: "users.manage", allowed: true }] },
        "users.manage",
      ),
    ).toBe(false);
    expect(
      hasPermission(
        {
          ...employee,
          isOwner: true,
          grants: [{ code: "owner.transfer", allowed: true }],
        },
        "owner.transfer",
      ),
    ).toBe(false);
  });

  it("invitado y desactivado no tienen permisos aunque sean ADMIN", () => {
    for (const status of ["INVITED", "DISABLED"] as const)
      expect(hasPermission({ ...admin, status }, "company.manage")).toBe(false);
  });

  it("código desconocido y grants contradictorios se deniegan", () => {
    expect(hasPermission(admin, "not.real")).toBe(false);
    expect(
      hasPermission(
        {
          ...employee,
          grants: [
            { code: "clients.read", allowed: true },
            { code: "clients.read", allowed: false },
          ],
        },
        "clients.read",
      ),
    ).toBe(false);
  });
});
