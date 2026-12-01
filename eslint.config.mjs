import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import boundaries from "eslint-plugin-boundaries";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "legacy/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
  ]),
  {
    plugins: {
      boundaries,
    },
    settings: {
      "import/resolver": {
        typescript: {
          alwaysTryTypes: true,
        },
      },
      "boundaries/include": [
        "app/**/*.{ts,tsx}",
        "lib/**/*.{ts,tsx}",
        "modules/**/*.{ts,tsx}",
      ],
      "boundaries/elements": [
        {
          type: "app",
          pattern: "app",
        },
        {
          type: "lib",
          pattern: "lib",
        },
        {
          type: "integration-provider",
          pattern: "modules/integrations/*",
        },
        {
          type: "payment-provider",
          pattern: "modules/payments/providers/*",
        },
        {
          type: "module",
          pattern: "modules/*",
          capture: ["domain"],
        },
      ],
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "react/no-danger": "error",
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message:
            "Access environment variables only through lib/env.ts (AGENTS.md).",
        },
      ],
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          policies: [
            {
              from: [{ element: { type: "app" } }],
              allow: [
                { to: { element: { type: "app" } } },
                { to: { element: { type: "lib" } } },
                {
                  to: {
                    element: {
                      type: "module",
                      internalPath: "{commands,queries,dto}.ts",
                    },
                  },
                },
              ],
            },
            {
              from: [{ element: { type: "lib" } }],
              allow: [{ to: { element: { type: "lib" } } }],
            },
            {
              from: [{ element: { type: "module" } }],
              allow: [
                { to: { element: { type: "lib" } } },
                {
                  to: {
                    element: {
                      type: "module",
                      captured: { domain: "{{from.domain}}" },
                    },
                  },
                },
                {
                  to: {
                    element: {
                      type: "module",
                      internalPath: "{commands,queries,dto,events}.ts",
                    },
                  },
                },
              ],
            },
            {
              from: [
                {
                  element: {
                    type: "module",
                    captured: { domain: "payments" },
                  },
                },
              ],
              allow: [{ to: { element: { type: "payment-provider" } } }],
            },
            {
              from: [{ element: { type: "integration-provider" } }],
              allow: [
                { to: { element: { type: "lib" } } },
                { to: { element: { type: "integration-provider" } } },
                {
                  to: {
                    element: {
                      type: "module",
                      internalPath: "{commands,queries,dto,events}.ts",
                    },
                  },
                },
              ],
            },
            {
              from: [{ element: { type: "payment-provider" } }],
              allow: [
                { to: { element: { type: "lib" } } },
                { to: { element: { type: "payment-provider" } } },
                {
                  to: {
                    element: {
                      type: "module",
                      captured: { domain: "payments" },
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  },
  // Block non-payments modules, app, and lib from importing provider/integration internals
  {
    files: ["modules/**/*.ts", "app/**/*.{ts,tsx}", "lib/**/*.ts"],
    ignores: ["modules/payments/**", "modules/integrations/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/modules/payments/providers/*",
                "@/modules/payments/providers/**",
                "**/modules/payments/providers/**",
              ],
              message:
                "Payment provider DTOs/adapters must stay inside modules/payments/providers/** (AGENTS.md).",
            },
            {
              group: [
                "@/modules/integrations/*",
                "@/modules/integrations/**",
                "**/modules/integrations/**",
              ],
              message:
                "External integration DTOs must stay inside modules/integrations/** (AGENTS.md).",
            },
          ],
        },
      ],
    },
  },
  // Allow process.env in lib/env.ts, config files, scripts, and tests
  {
    files: [
      "lib/env.ts",
      "lib/env.test.ts",
      "*.config.{ts,mts,mjs,js}",
      "scripts/**/*.ts",
      "tests/**/*.{ts,tsx}",
      "**/*.test.ts",
    ],
    rules: {
      "no-restricted-properties": "off",
    },
  },
]);

export default eslintConfig;
