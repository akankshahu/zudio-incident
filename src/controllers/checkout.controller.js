const pool = require('../db')

const checkout = async (req, res) => {
  let client

  try {
    client = await pool.connect()
    const userId = req.user.userId
    const { items, couponCode, shippingAddress } = req.body

    // items should be an array of { productId, quantity }
    if (!items || items.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' })
    }

    if (!shippingAddress) {
      return res.status(400).json({ error: 'Shipping address is required' })
    }

    await client.query('BEGIN')

    let totalAmount = 0
    let discount = 0
    const cartItems = []

    for (const item of items) {
      if (!item.productId || !item.quantity || item.quantity <= 0) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: 'Invalid cart item' })
      }

      const productResult = await client.query(
        'SELECT id, name, price, stock FROM products WHERE id = $1 FOR UPDATE',
        [item.productId]
      )

      if (productResult.rows.length === 0) {
        await client.query('ROLLBACK')
        return res.status(404).json({ error: `Product ${item.productId} not found` })
      }

      const product = productResult.rows[0]

      if (product.stock < item.quantity) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: `Insufficient stock for ${product.name}` })
      }

      totalAmount += parseFloat(product.price) * item.quantity
      cartItems.push({ ...item, product })
    }

    if (couponCode) {
      const couponResult = await client.query(
        'UPDATE coupons SET used = true WHERE code = $1 AND used = false AND expires_at > NOW() RETURNING id, discount_amount',
        [couponCode]
      )

      if (couponResult.rows.length === 0) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: 'Invalid or expired coupon' })
      }

      discount = parseFloat(couponResult.rows[0].discount_amount)
      totalAmount = Math.max(0, totalAmount - discount)
    }

    const orderResult = await client.query(
      'INSERT INTO orders (user_id, total_amount, discount, shipping_address, status) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [userId, totalAmount, discount, shippingAddress, 'pending']
    )

    const order = orderResult.rows[0]

    for (const item of cartItems) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, product_name, product_price, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)',
        [order.id, item.productId, item.product.name, item.product.price, item.quantity, item.product.price]
      )

      const stockResult = await client.query(
        'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1 RETURNING stock',
        [item.quantity, item.productId]
      )

      if (stockResult.rows.length === 0) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: `Insufficient stock for ${item.product.name}` })
      }
    }

    await client.query('COMMIT')

    res.status(201).json({
      message: 'Order placed successfully',
      order,
      discount,
    })
  } catch (err) {
    try {
      if (client) {
        await client.query('ROLLBACK')
      }
    } catch (rollbackErr) {
      console.error('checkout rollback error:', rollbackErr.message)
    }
    console.error('checkout error:', err.message)
    res.status(500).json({ error: 'Checkout failed' })
  } finally {
    if (client) {
      client.release()
    }
  }
}

module.exports = { checkout }
