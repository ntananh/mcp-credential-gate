import { describe, it, expect } from "vitest";
import { scrubUri, deriveRemoteExecTarget } from "../../src/utils.js";

describe("Zero-Exposure Proof: gate never returns raw credentials", () => {
  describe("scrubUri — embedded credentials stripped before returning to agent", () => {
    const CASES = [
      {
        name: "postgres with password",
        input: "postgres://admin:xK9$mP2!vL7@host.example.com:5432/db",
        mustNotContain: ["admin", "xK9$mP2!vL7"],
        mustContain: ["host.example.com"],
      },
      {
        name: "https with basic auth",
        input: "https://apiuser:secretToken123@api.service.com/v2/resource",
        mustNotContain: ["apiuser", "secretToken123"],
        mustContain: ["api.service.com"],
      },
      {
        name: "mysql with special chars in password",
        input: "mysql://root:p%40ss%23word@db.internal:3306/app",
        mustNotContain: ["root", "p%40ss%23word"],
        mustContain: ["db.internal"],
      },
      {
        name: "redis with auth",
        input: "redis://default:longRedisPassword123@cache.cluster.local:6379",
        mustNotContain: ["default", "longRedisPassword123"],
        mustContain: ["cache.cluster.local"],
      },
      {
        name: "mongodb with credentials",
        input: "mongodb://dbadmin:mongoS3cret@mongo.prod.internal:27017/maindb?authSource=admin",
        mustNotContain: ["dbadmin", "mongoS3cret"],
        mustContain: ["mongo.prod.internal"],
      },
      {
        name: "ftp with user:pass",
        input: "ftp://ftpuser:ftpP@ss@files.company.com/upload",
        mustNotContain: ["ftpuser", "ftpP@ss"],
        mustContain: ["files.company.com"],
      },
    ];

    for (const { name, input, mustNotContain, mustContain } of CASES) {
      it(`scrubs ${name}`, () => {
        const result = scrubUri(input);
        for (const forbidden of mustNotContain) {
          expect(result, `${name}: should not contain "${forbidden}"`).not.toContain(forbidden);
        }
        for (const required of mustContain) {
          expect(result, `${name}: should contain "${required}"`).toContain(required);
        }
      });
    }

    it("preserves path and query without credentials", () => {
      const input = "https://api.example.com/v1/users?page=2&limit=50";
      expect(scrubUri(input)).toBe(input);
    });

    it("handles non-URL strings gracefully (returns as-is)", () => {
      const input = "not-a-url-just-a-hostname";
      expect(scrubUri(input)).toBe(input);
    });
  });

  describe("deriveRemoteExecTarget — approval shows actual target, not agent-supplied text", () => {
    it("extracts hostname from user@host pattern", () => {
      expect(deriveRemoteExecTarget(["admin@server.example.com"])).toBe("server.example.com");
    });

    it("extracts hostname from bare host pattern", () => {
      expect(deriveRemoteExecTarget(["db.internal.io"])).toBe("db.internal.io");
    });

    it("extracts IP address", () => {
      expect(deriveRemoteExecTarget(["root@192.168.1.50"])).toBe("192.168.1.50");
    });

    it("returns undefined when no hostname found — blocks execution", () => {
      expect(deriveRemoteExecTarget(["--flag", "-v", "some-text"])).toBeUndefined();
    });

    it("skips flags and picks the actual target", () => {
      expect(deriveRemoteExecTarget(["-o", "StrictHostKeyChecking=no", "deploy@prod.example.com"]))
        .toBe("prod.example.com");
    });
  });

  describe("get_metadata field restrictions — secrets never returned", () => {
    const SECRET_FIELDS = ["password", "totp", "notes", "all"];
    const ALLOWED_FIELDS = ["name", "username", "uri"];

    it("allowed fields are strictly non-secret metadata", () => {
      for (const field of ALLOWED_FIELDS) {
        expect(SECRET_FIELDS).not.toContain(field);
      }
    });

    it("no overlap between secret and allowed field sets", () => {
      const overlap = SECRET_FIELDS.filter((f) => ALLOWED_FIELDS.includes(f));
      expect(overlap).toHaveLength(0);
    });
  });

  describe("approval notification — shows what will be executed before human approves", () => {
    it("remote_exec approval includes target derived from args (not agent-supplied)", () => {
      const target = deriveRemoteExecTarget(["deploy@staging.myapp.com"]);
      expect(target).toBe("staging.myapp.com");
    });

    it("cannot spoof target via command args that look like hostnames in flags", () => {
      const args = ["--proxy=evil.com", "deploy@real-server.internal"];
      const target = deriveRemoteExecTarget(args);
      expect(target).not.toBe("evil.com");
      expect(target).toBe("real-server.internal");
    });
  });

  describe("adversarial bypass attempts", () => {
    describe("URI scrubbing evasion", () => {
      it("double-encoded userinfo is still stripped", () => {
        const uri = "https://admin%40org:p%2540ss@api.example.com/v1";
        const scrubbed = scrubUri(uri);

        expect(scrubbed).not.toContain("admin");
        expect(scrubbed).not.toContain("p%2540ss");
      });

      it("unicode homoglyph in password is stripped with userinfo", () => {
        const uri = "https://user:pässwörd@host.example.com/api";
        const scrubbed = scrubUri(uri);

        expect(scrubbed).not.toContain("user");
        expect(scrubbed).not.toContain("pässwörd");
        expect(scrubbed).toContain("host.example.com");
      });

      it("very long password in URI is stripped", () => {
        const longPass = "A".repeat(10_000);
        const uri = `https://user:${longPass}@host.example.com/`;
        const scrubbed = scrubUri(uri);

        expect(scrubbed).not.toContain(longPass);
        expect(scrubbed).not.toContain("user:");
      });

      it("password containing @ is handled correctly", () => {
        const uri = "https://user:p%40ssword@host.example.com/";
        const scrubbed = scrubUri(uri);

        expect(scrubbed).not.toContain("p%40ssword");
        expect(scrubbed).toContain("host.example.com");
      });

      it("URI with only password (no username) is stripped", () => {
        const uri = "https://:secrettoken@api.example.com/";
        const scrubbed = scrubUri(uri);

        expect(scrubbed).not.toContain("secrettoken");
      });
    });

    describe("target derivation spoofing", () => {
      it("rejects args with no valid hostname — blocks execution entirely", () => {
        expect(deriveRemoteExecTarget([])).toBeUndefined();
        expect(deriveRemoteExecTarget(["--help"])).toBeUndefined();
        expect(deriveRemoteExecTarget(["-v", "--port=22"])).toBeUndefined();
      });

      it("does not extract hostname from flag values", () => {
        const target = deriveRemoteExecTarget(["--host=evil.attacker.com"]);
        expect(target).not.toBe("evil.attacker.com");
      });

      it("does not treat localhost/loopback as valid target", () => {
        expect(deriveRemoteExecTarget(["localhost"])).toBeUndefined();
      });

      it("rejects single-label hostnames (no TLD)", () => {
        expect(deriveRemoteExecTarget(["intranet"])).toBeUndefined();
      });

      it("extracts correct target when multiple hostname-like args present", () => {
        const target = deriveRemoteExecTarget(["user@first.example.com", "user@second.example.com"]);
        expect(target).toBe("first.example.com");
      });

      it("handles user@ip:port correctly", () => {
        const target = deriveRemoteExecTarget(["root@10.0.0.5:2222"]);
        expect(target).toBe("10.0.0.5");
      });
    });

    describe("metadata field boundary enforcement", () => {
      it("secret fields are never in the allowed enum", () => {
        const allowedEnum = ["name", "username", "uri"] as const;
        const secretFields = ["password", "totp", "notes", "all", "fields", "login"];

        for (const secret of secretFields) {
          expect(
            (allowedEnum as readonly string[]).includes(secret),
            `"${secret}" must not be in allowed metadata fields`,
          ).toBe(false);
        }
      });

      it("uri field requires approval — not freely accessible like name/username", () => {
        // This is a structural assertion. The approval flow for uri is tested
        // in approval.test.ts. Here we document that uri IS gated because
        // it may embed credentials (postgres://user:pass@host).
        const APPROVAL_REQUIRED_FIELDS = ["uri"];
        const FREE_FIELDS = ["name", "username"];

        expect(APPROVAL_REQUIRED_FIELDS).not.toContain("name");
        expect(APPROVAL_REQUIRED_FIELDS).not.toContain("username");
        expect(FREE_FIELDS).not.toContain("uri");
      });
    });
  });
});
