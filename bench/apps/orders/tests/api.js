const baseUrl = process.env.BASE_URL;
if (!baseUrl) throw new Error("Set BASE_URL to the address of a running server");

/** Sends one request and returns its status and JSON body. */
export async function call(method, path, body) {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

export const get = (path) => call("GET", path);

/** Creates something and returns it. */
export async function create(path, body) {
  const response = await call("POST", path, body);
  if (response.status !== 201) throw new Error(`POST ${path}: ${JSON.stringify(response)}`);
  return response.body;
}

/** A customer with two people and two products. The name keeps test files apart. */
export async function createShop(name) {
  const customer = await create("/customers", { name, email: `${name}@example.com`, countryCode: "IN" });
  const users = [];
  for (const person of ["Asha", "Ben"]) {
    users.push(await create("/users", {
      customerId: customer.id, name: `${person} of ${name}`, email: `${person.toLowerCase()}@${name}.example.com`,
    }));
  }
  const products = [];
  for (const [kind, priceCents] of [["desk", 25000], ["lamp", 4000]]) {
    products.push(await create("/products", { sku: `${name}-${kind}`, name: `${kind} by ${name}`, priceCents }));
  }
  return { customer, users, products };
}

/** Places one order. `lines` are pairs of a product and a quantity. */
export function placeOrder(customer, lines, more = {}) {
  return create("/orders", {
    customerId: customer.id,
    items: lines.map(([product, quantity]) => ({ productId: product.id, quantity })),
    shippingAddress: `12 Station Road, ${customer.name}`,
    ...more,
  });
}
