import { describe, expect, it } from "vitest";
import { detectComposerSecrets, redactComposerSecrets, SECRET_PLACEHOLDER } from "./composer-secret";

describe("detectComposerSecrets", () => {
  it("detects well-known provider prefixes, JWTs, and PEM private keys", () => {
    const samples: Array<[string, string]> = [
      ["OpenAI key", "Use sk-proj-AbCdEf1234567890GhIjKlMnOpQrStUvWxYz for tests"],
      ["Anthropic key", "key: sk-ant-api03-AbCdEf1234567890_GhIjKlMnOp"],
      ["GitHub classic", "token=ghp_1234567890abcdef1234567890ABCDEF1234"],
      ["GitHub fine-grained", "github_pat_11AAAAAA0123456789_abcdefghijklmnopQRSTUV"],
      ["Slack bot token", `SLACK_TOKEN=${["xoxb", "1234567890", "1234567890", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-")}`],
      ["Slack user token", ["xoxp", "1234567890", "1234567890", "1234567890", "abcdef123456"].join("-")],
      ["AWS key + secret", "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\nAWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"],
      ["Google API key", "AIzaSyD-1234567890abcdefghijklmnopqrstu"],
      ["GitLab PAT", "glpat-AbCdEf1234567890_xyz123"],
      ["Bearer JWT", "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
      ["PEM private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWy\n-----END RSA PRIVATE KEY-----"],
    ];

    for (const [label, sample] of samples) {
      const found = detectComposerSecrets(sample);
      expect(found.length, label).toBeGreaterThan(0);
    }
  });

  it("redacts both the AWS access key ID and its 40-char secret", () => {
    const text = "id=AKIAIOSFODNN7EXAMPLE secret=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    expect(redactComposerSecrets(text)).toBe(`id=${SECRET_PLACEHOLDER} secret=${SECRET_PLACEHOLDER}`);
  });

  it("detects high-entropy >=32 char tokens next to secret keywords", () => {
    const withEquals = "api_key=k9Xm2pQr7vW4nZ8bC1dF6gH3jL5mN0pQ";
    expect(detectComposerSecrets(withEquals)).toHaveLength(1);
    expect(redactComposerSecrets(withEquals)).toBe(`api_key=${SECRET_PLACEHOLDER}`);

    const withProse = "My password is 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c for staging";
    expect(detectComposerSecrets(withProse)).toHaveLength(1);
    expect(redactComposerSecrets(withProse)).toBe(`My password is ${SECRET_PLACEHOLDER} for staging`);

    const withBearer = "Bearer t8K3mN9pQ2rS5vW7xZ1bC4dF6gH0jL2n";
    expect(detectComposerSecrets(withBearer)).toHaveLength(1);
  });

  it("does not flag normal prose, URLs, git SHAs, or UUIDs", () => {
    const benign = [
      "Please check the keyboard layout and token counting in the chat view.",
      "The secret to good pasta is salting the water generously before boiling.",
      "Read https://example.com/docs/api-key/k9Xm2pQr7vW4nZ8bC1dF6gH3jL5mN0pQ for details.",
      "Commit da39a3ee5e6b4b0d3255bfef95601890afd80709 fixed the key handling.",
      "key: da39a3ee5e6b4b0d3255bfef95601890afd80709",
      "token: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "token: 550e8400-e29b-41d4-a716-446655440000",
      "The password field is ValidateUserPasswordInputComponent.",
      "Set secret = my_super_long_configuration_variable_name in config.",
      "The key file lives at src/components/composer/secret/warning/panel.tsx.",
      "Short sk-test slug or xox-short are not real keys.",
    ];

    for (const line of benign) {
      expect(detectComposerSecrets(line), line).toEqual([]);
    }
  });

  it("replaces every detected match while preserving surrounding text", () => {
    const text = "First sk-ant-api03-AbCdEf1234567890_GhIjKlMnOp and then glpat-AbCdEf1234567890_xyz123 done.";
    expect(redactComposerSecrets(text)).toBe(`First ${SECRET_PLACEHOLDER} and then ${SECRET_PLACEHOLDER} done.`);
  });
});
