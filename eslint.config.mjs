import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import boundaries from "eslint-plugin-boundaries";

/**
 * Infrastructure libraries encapsulated by a single owner module (F1-00).
 * Each spec that introduces an infrastructure dependency adds its row here.
 *
 * Example:
 *   { pkg: "better-auth", ownerGlobs: ["modules/identity/**"] }
 */
export const ENCAPSULATED_LIBRARIES = [
  { pkg: "nodemailer", ownerGlobs: ["modules/notifications/**"] },
  { pkg: "web-push", ownerGlobs: ["modules/notifications/**"] },
  { pkg: "better-auth", ownerGlobs: ["modules/identity/**"] },
  { pkg: "sharp", ownerGlobs: ["modules/catalog/**"] },
  { pkg: "csv-parse", ownerGlobs: ["modules/catalog/**"] },
  { pkg: "qrcode", ownerGlobs: ["lib/qr.ts", "modules/payments/**"] },
];

const BASE_RESTRICTED_IMPORTS = [
  {
    group: [
      "@/modules/payments/providers/*",
      "@/modules/payments/providers/**",
      "**/modules/payments/providers/**",
      "./providers/*",
      "./providers/**",
      "../providers/*",
      "../providers/**",
      "!@/modules/payments/providers/registry",
      "!@/modules/payments/providers/index",
      "!./providers/registry",
      "!./providers/index",
      "!../providers/registry",
      "!../providers/index",
    ],
    ownerGlobs: ["modules/payments/providers/**"],
    message:
      "Payment provider DTOs/adapters must stay inside modules/payments/providers/**; outside providers/, only providers/registry or providers/index may be imported (AGENTS.md, F3b-01 AC-9).",
  },
  {
    group: [
      "@/modules/fulfillment/providers/*",
      "@/modules/fulfillment/providers/**",
      "**/modules/fulfillment/providers/**",
      "./providers/*",
      "./providers/**",
      "../providers/*",
      "../providers/**",
      "!@/modules/fulfillment/providers/registry",
      "!@/modules/fulfillment/providers/index",
      "!./providers/registry",
      "!./providers/index",
      "!../providers/registry",
      "!../providers/index",
    ],
    ownerGlobs: ["modules/fulfillment/providers/**"],
    message:
      "Fulfillment provider DTOs/adapters must stay inside modules/fulfillment/providers/**; outside providers/, only providers/registry or providers/index may be imported (AGENTS.md, F3d-02).",
  },
  {
    group: [
      "@/modules/integrations/*",
      "@/modules/integrations/**",
      "**/modules/integrations/**",
    ],
    ownerGlobs: ["modules/integrations/**"],
    message:
      "External integration DTOs must stay inside modules/integrations/** (AGENTS.md).",
  },
];

function buildRestrictedImportConfigs(encapsulatedLibraries) {
  const allRules = [
    ...BASE_RESTRICTED_IMPORTS,
    ...encapsulatedLibraries.map((entry) => ({
      group: [entry.pkg, `${entry.pkg}/*`],
      ownerGlobs: entry.ownerGlobs,
      message: `Infrastructure library "${entry.pkg}" is encapsulated and may only be imported inside ${entry.ownerGlobs.join(", ")} (AGENTS.md).`,
    })),
  ];

  const allPatterns = allRules.map(({ group, message }) => ({ group, message }));
  const uniqueOwnerGlobs = Array.from(
    new Set(allRules.flatMap((rule) => rule.ownerGlobs)),
  );

  const configs = [
    {
      files: ["modules/**/*.{ts,tsx}", "app/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": ["error", { patterns: allPatterns }],
      },
    },
  ];

  for (const ownerGlob of uniqueOwnerGlobs) {
    const remainingPatterns = allRules
      .filter((rule) => !rule.ownerGlobs.includes(ownerGlob))
      .map(({ group, message }) => ({ group, message }));

    configs.push({
      files: [ownerGlob],
      rules: {
        "no-restricted-imports":
          remainingPatterns.length > 0
            ? ["error", { patterns: remainingPatterns }]
            : "off",
      },
    });
  }

  return configs;
}

export function createEslintConfig(
  encapsulatedLibraries = ENCAPSULATED_LIBRARIES,
) {
  return defineConfig([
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
      "public/vendor/cielo/**",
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
            type: "fulfillment-provider",
            pattern: "modules/fulfillment/providers/*",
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
              // F1-00: Module schema.ts files may import another module's schema.ts (for FKs only; acyclicity enforced by tests/lint/schema-graph.test.ts)
              {
                from: [
                  {
                    element: {
                      type: "module",
                      fileInternalPath: "schema.ts",
                    },
                  },
                ],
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
                        internalPath: "schema.ts",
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
                from: [
                  {
                    element: {
                      type: "module",
                      captured: { domain: "fulfillment" },
                    },
                  },
                ],
                allow: [{ to: { element: { type: "fulfillment-provider" } } }],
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
              {
                from: [{ element: { type: "fulfillment-provider" } }],
                allow: [
                  { to: { element: { type: "lib" } } },
                  { to: { element: { type: "fulfillment-provider" } } },
                  {
                    to: {
                      element: {
                        type: "module",
                        captured: { domain: "fulfillment" },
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
    ...buildRestrictedImportConfigs(encapsulatedLibraries),
    // F1-05: Server Actions files must not read session cookies directly (use action wrappers)
    {
      files: ["app/**/actions.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "next/headers",
                importNames: ["cookies"],
                message:
                  "Do not read session cookies in app/**/actions.ts. Use withStaffAction, withCustomerAction, or withPublicAction (F1-05).",
              },
            ],
            patterns: [
              {
                group: ["better-auth", "better-auth/*"],
                message:
                  "better-auth may only be imported inside modules/identity/** (AGENTS.md).",
              },
            ],
          },
        ],
      },
    },
    // Allow process.env.NEXT_RUNTIME in Next.js instrumentation.ts so Turbopack can
    // statically tree-shake Node-only imports from the Edge instrumentation bundle (F3-00)
    {
      files: ["instrumentation.ts"],
      rules: {
        "no-restricted-properties": "off",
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
}

const eslintConfig = createEslintConfig();

export default eslintConfig;
