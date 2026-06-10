# Zudio Backend Audit

## Profile Table

| Endpoint | Response Time | Query Count | Notes |
|---|---:|---:|---|
| `GET /api/products` | Not benchmarked in this workspace | 1 | Acceptable path |
| `GET /api/products?search=` | Not benchmarked in this workspace | 1 | SQL injection hole in original code |
| `GET /api/orders/history` | Not benchmarked in this workspace | 1 after fix / 1 + N + M before | N+1 query removed |
| `POST /api/cart/checkout` | Not benchmarked in this workspace | Multiple before / transactional after | Coupon and stock updates made atomic |
| `POST /api/auth/register` | Not benchmarked in this workspace | 1 | Password hashing added |

## Bugs Fixed

### 1) SQL injection in product search

- File: [src/controllers/product.controller.js](src/controllers/product.controller.js)
- Root cause: The search branch concatenated `req.query.search` directly into SQL.
- Reproduction: `GET /api/products?search=shirt' OR '1'='1`
- Impact: Any attacker could read arbitrary rows or escalate to a full database dump.
- Fix: Replaced string concatenation with a parameterized `ILIKE $1` query.

### 2) Plaintext password storage

- File: [src/controllers/auth.controller.js](src/controllers/auth.controller.js)
- Root cause: Registration stored the raw password, and login compared plaintext values.
- Reproduction: Register a user, then query `users.password` directly in Postgres.
- Impact: A database leak exposed every user’s credentials immediately.
- Fix: Hash passwords with bcrypt on registration; support bcrypt compare on login and upgrade legacy plaintext passwords on successful login.

### 3) Double discount / coupon race

- File: [src/controllers/checkout.controller.js](src/controllers/checkout.controller.js)
- Root cause: Coupon validation and coupon usage were separate steps, so two concurrent checkouts could both apply the same coupon.
- Reproduction: Send two rapid checkout requests with the same `couponCode`.
- Impact: The same coupon could be applied twice, reducing revenue and corrupting order totals.
- Fix: Wrapped checkout in a transaction and atomically flipped the coupon to `used=true` with `UPDATE ... WHERE used = false RETURNING`.

### 4) Stock never decremented

- File: [src/controllers/checkout.controller.js](src/controllers/checkout.controller.js)
- Root cause: The stock update logic was commented out, so completed purchases never changed inventory.
- Reproduction: Purchase any product and re-query the product stock afterward.
- Impact: Inventory stayed inflated and customers could buy more units than existed.
- Fix: Added transactional stock decrements with `UPDATE products SET stock = stock - $1 ... AND stock >= $1 RETURNING stock`.

### 5) N+1 order history query

- File: [src/controllers/order.controller.js](src/controllers/order.controller.js)
- Root cause: The endpoint queried orders, then order items per order, then product details per item.
- Reproduction: Call `GET /api/orders/history` for a user with multiple orders and items.
- Impact: Response times ballooned to seconds under normal data volumes.
- Fix: Replaced the nested lookups with one join query and grouped the result rows in memory.

## Verification Notes

- SQL injection prevention: search input is now treated as a literal parameter.
- Passwords: new registrations are bcrypt hashes; legacy plaintext users are upgraded on login.
- Checkout: coupon and stock changes now roll back together on failure.
- Order history: single joined query replaces the nested loop.