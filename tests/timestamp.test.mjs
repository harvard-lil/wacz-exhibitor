import assert from "node:assert/strict";
import test from "node:test";

async function embed(ts) {
  const attributes = new Map();
  let onMessage;
  const location = new URL("https://example.org/embed/?source=test.wacz");
  location.searchParams.set("ts", ts);
  globalThis.window = { location, addEventListener: (_, handler) => { onMessage = handler; } };
  globalThis.parent = { window: {} };
  globalThis.document = {
    createElement: () => ({
      setAttribute: (name, value) => attributes.set(name, String(value)),
      getAttribute: name => attributes.get(name),
    }),
    querySelector: () => ({ appendChild() {} }),
  };

  await import(`../html/embed/index.js?ts=${encodeURIComponent(ts)}`);
  return {
    timestamp: () => attributes.get("ts"),
    update: updateTs => onMessage({ source: parent.window, data: { updateTs } }),
  };
}

test("query and numeric message agree at the Unix epoch", async () => {
  const player = await embed("20240229123456");
  assert.equal(player.timestamp(), "20240229123456");
  player.update(0);
  assert.equal(player.timestamp(), "19700101000000");
  player.update(-1);
  assert.equal(player.timestamp(), "19691231235959");
});

test("invalid input leaves the current capture alone", async () => {
  const player = await embed("123ms");
  assert.equal(player.timestamp(), undefined);
  player.update(1709208000000);
  assert.equal(player.timestamp(), "20240229120000");
  for (const invalid of [null, "", false, "no date", "20230229000000", "20241301000000"]) {
    player.update(invalid);
    assert.equal(player.timestamp(), "20240229120000");
  }
});
