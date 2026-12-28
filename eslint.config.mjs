import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: ["packages/domain/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@hacienda/*",
                "node:*",
                "pg",
                "express",
                "react",
                "@node-rs/*",
                "@inquirer/*",
              ],
              message:
                "El dominio no depende de infraestructura ni de otras capas.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/application/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@hacienda/persistence-pg",
                "@hacienda/security",
                "@hacienda/api",
                "node:*",
                "pg",
                "express",
                "react",
                "@node-rs/*",
                "@inquirer/*",
              ],
              message:
                "Application depende de puertos y dominio, no de adaptadores.",
            },
          ],
        },
      ],
    },
  },
);
