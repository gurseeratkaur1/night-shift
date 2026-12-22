import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // .night/ holds this laptop's automation. Git does not track it either.
  { ignores: ["**/node_modules/", "coverage/", ".cache/", "runs/", ".night/"] },
  js.configs.recommended,
  {
    files: ["bench/apps/**/*.js"],
    languageOptions: {
      globals: { Buffer: "readonly", URL: "readonly", console: "readonly", fetch: "readonly", process: "readonly" },
    },
  },
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Everything random comes from an explicit seed (plan, section 5, rule 5).
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: "Use an explicit seed." },
      ],
    },
  },
);
