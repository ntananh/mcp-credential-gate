import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BitwardenApiProvider } from "../../src/providers/bitwarden-api.js";

const mockFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ITEM_FIXTURE = {
  id: "item-001",
  name: "My Service",
  login: {
    username: "alice",
    password: "hunter2",
    uris: [{ uri: "https://example.com" }],
  },
};

const SEARCH_ITEMS_FIXTURE = [
  { id: "item-001", name: "My Service", login: { username: "alice" } },
  { id: "item-002", name: "Other", login: { username: "bob" } },
];

// Build a mock Response object from a bw serve API envelope
function apiResponse(data: unknown, success = true, message?: string): Response {
  const body: Record<string, unknown> = { success, data };
  if (message !== undefined) {
    body["message"] = message;
  }
  return {
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

// Build a Response representing a bw serve API failure
function apiError(message: string): Response {
  return apiResponse(null, false, message);
}

function providerWithUrl(url: string): BitwardenApiProvider {
  vi.stubEnv("BW_SERVE_URL", url);
  return BitwardenApiProvider.fromEnv();
}

function defaultProvider(): BitwardenApiProvider {
  return providerWithUrl("http://localhost:8087");
}

describe("BitwardenApiProvider", () => {
  describe("fromEnv()", () => {
    it("reads BW_SERVE_URL from the environment", () => {
      vi.stubEnv("BW_SERVE_URL", "http://localhost:8087");
      expect(() => BitwardenApiProvider.fromEnv()).not.toThrow();
    });

    it("uses http://localhost:8087 when BW_SERVE_URL is absent", () => {
      expect(() => BitwardenApiProvider.fromEnv()).not.toThrow();
    });

    it("accepts https:// on any host", () => {
      vi.stubEnv("BW_SERVE_URL", "https://remote-vault.example.com");
      expect(() => BitwardenApiProvider.fromEnv()).not.toThrow();
    });

    it("accepts http://localhost", () => {
      vi.stubEnv("BW_SERVE_URL", "http://localhost:8087");
      expect(() => BitwardenApiProvider.fromEnv()).not.toThrow();
    });

    it("accepts http://127.0.0.1", () => {
      vi.stubEnv("BW_SERVE_URL", "http://127.0.0.1:8087");
      expect(() => BitwardenApiProvider.fromEnv()).not.toThrow();
    });

    it("rejects http:// on a non-localhost host", () => {
      vi.stubEnv("BW_SERVE_URL", "http://remote-vault.example.com");
      expect(() => BitwardenApiProvider.fromEnv()).toThrow();
    });

    it("rejects a non-URL string", () => {
      vi.stubEnv("BW_SERVE_URL", "not-a-url");
      expect(() => BitwardenApiProvider.fromEnv()).toThrow();
    });
  });

  describe("search()", () => {
    it("calls the correct bw serve endpoint with the search query param", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(
        apiResponse({ data: SEARCH_ITEMS_FIXTURE }),
      );

      await provider.search("My Service");

      expect(mockFetch).toHaveBeenCalledOnce();
      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain("/list/object/items");
      expect(url).toContain("search=My+Service");
    });

    it("returns mapped id, name, and username fields", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(
        apiResponse({ data: SEARCH_ITEMS_FIXTURE }),
      );

      const results = await provider.search("anything");

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ id: "item-001", name: "My Service", username: "alice" });
      expect(results[1]).toEqual({ id: "item-002", name: "Other", username: "bob" });
    });

    it("throws when the API envelope has success:false", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiError("vault is locked"));

      await expect(provider.search("x")).rejects.toThrow("vault is locked");
    });

    it("throws with a fallback message when success:false and no message field", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse(null, false));

      await expect(provider.search("x")).rejects.toThrow("bw serve request failed");
    });

    it("throws when the response data does not match vaultItemSchema for list items", async () => {
      const provider = defaultProvider();
      // Item missing the required 'name' field
      mockFetch.mockResolvedValueOnce(
        apiResponse({ data: [{ id: "x" }] }),
      );

      await expect(provider.search("x")).rejects.toThrow();
    });
  });

  describe("getItem()", () => {
    it("calls the correct bw serve endpoint with the URL-encoded id", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse(ITEM_FIXTURE));

      await provider.getItem("item-001");

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain("/object/item/item-001");
    });

    it("URL-encodes special characters in the item id", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse(ITEM_FIXTURE));

      await provider.getItem("item with spaces/slashes");

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).not.toContain(" ");
      expect(url).toContain(encodeURIComponent("item with spaces/slashes"));
    });

    it("returns a parsed VaultItem with all fields", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse(ITEM_FIXTURE));

      const item = await provider.getItem("item-001");

      expect(item.id).toBe("item-001");
      expect(item.name).toBe("My Service");
      expect(item.login?.username).toBe("alice");
      expect(item.login?.password).toBe("hunter2");
    });

    it("throws when the API envelope has success:false", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiError("Object not found."));

      await expect(provider.getItem("missing")).rejects.toThrow("Object not found.");
    });

    it("throws when response data fails vaultItemSchema validation", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse({ id: "x" }));

      await expect(provider.getItem("x")).rejects.toThrow();
    });
  });

  describe("getTotp()", () => {
    it("calls the correct bw serve endpoint with the URL-encoded id", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse({ data: "123456" }));

      await provider.getTotp("item-001");

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain("/object/totp/item-001");
    });

    it("returns the TOTP code string from the nested data field", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiResponse({ data: "987654" }));

      const totp = await provider.getTotp("item-001");

      expect(totp).toBe("987654");
    });

    it("throws when the API envelope has success:false", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce(apiError("TOTP not configured."));

      await expect(provider.getTotp("item-001")).rejects.toThrow("TOTP not configured.");
    });

    it("throws when the nested data field is not a string", async () => {
      const provider = defaultProvider();
      // data should be { data: string } but we return { data: 123 }
      mockFetch.mockResolvedValueOnce(apiResponse({ data: 123 }));

      await expect(provider.getTotp("item-001")).rejects.toThrow();
    });
  });

  describe("request() – API envelope validation", () => {
    it("throws a Zod error when the response body is missing the success field", async () => {
      const provider = defaultProvider();
      mockFetch.mockResolvedValueOnce({
        json: vi.fn().mockResolvedValue({ data: "something" }),
      } as unknown as Response);

      await expect(provider.search("q")).rejects.toThrow();
    });

    it("uses the custom base URL for all requests", async () => {
      const provider = providerWithUrl("https://bw.internal:9000");
      mockFetch.mockResolvedValueOnce(
        apiResponse({ data: SEARCH_ITEMS_FIXTURE }),
      );

      await provider.search("test");

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toMatch(/^https:\/\/bw\.internal:9000\//);
    });
  });
});
