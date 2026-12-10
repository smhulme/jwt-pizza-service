const express = require('express');
const config = require('../config.js');
const { Role, DB } = require('../database/database.js');
const { authRouter } = require('./authRouter.js');
const { asyncHandler, StatusCodeError } = require('../endpointHelper.js');
const metrics = require('../metrics.js');
const logger = require('../logger.js');

const orderRouter = express.Router();

orderRouter.docs = [
  {
    method: 'GET',
    path: '/api/order/menu',
    description: 'Get the pizza menu',
    example: `curl localhost:3000/api/order/menu`,
    response: [{ id: 1, title: 'Veggie', image: 'pizza1.png', price: 0.0038, description: 'A garden of delight' }],
  },
  {
    method: 'PUT',
    path: '/api/order/menu',
    requiresAuth: true,
    description: 'Add an item to the menu',
    example: `curl -X PUT localhost:3000/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Student", "description": "No topping, no sauce, just carbs", "image":"pizza9.png", "price": 0.0001 }'  -H 'Authorization: Bearer tttttt'`,
    response: [{ id: 1, title: 'Student', description: 'No topping, no sauce, just carbs', image: 'pizza9.png', price: 0.0001 }],
  },
  {
    method: 'GET',
    path: '/api/order',
    requiresAuth: true,
    description: 'Get the orders for the authenticated user',
    example: `curl -X GET localhost:3000/api/order  -H 'Authorization: Bearer tttttt'`,
    response: { dinerId: 4, orders: [{ id: 1, franchiseId: 1, storeId: 1, date: '2024-06-05T05:14:40.000Z', items: [{ id: 1, menuId: 1, description: 'Veggie', price: 0.05 }] }], page: 1 },
  },
  {
    method: 'POST',
    path: '/api/order',
    requiresAuth: true,
    description: 'Create a order for the authenticated user',
    example: `curl -X POST localhost:3000/api/order -H 'Content-Type: application/json' -d '{"franchiseId": 1, "storeId":1, "items":[{ "menuId": 1, "description": "Veggie", "price": 0.05 }]}'  -H 'Authorization: Bearer tttttt'`,
    response: { order: { franchiseId: 1, storeId: 1, items: [{ menuId: 1, description: 'Veggie', price: 0.05 }], id: 1 }, jwt: '1111111111' },
  },
];

function isChaosEndpointEnabled() {
  return process.env.ENABLE_CHAOS_ENDPOINT === 'true';
}

let enableChaos = false;
orderRouter.put(
  '/chaos/:state',
  (req, res, next) => {
    if (!isChaosEndpointEnabled()) {
      return res.status(404).json({ message: 'unknown endpoint' });
    }
    next();
  },
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to modify chaos state', 403);
    }
    enableChaos = req.params.state === 'true';
    res.json({ chaos: enableChaos });
  })
);

// getMenu
orderRouter.get(
  '/menu',
  asyncHandler(async (req, res) => {
    res.send(await DB.getMenu());
  })
);

// addMenuItem
orderRouter.put(
  '/menu',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to add menu item', 403);
    }

    const addMenuItemReq = req.body;
    if (
      typeof addMenuItemReq?.price !== 'number' ||
      !Number.isFinite(addMenuItemReq.price) ||
      addMenuItemReq.price < 0
    ) {
      throw new StatusCodeError('invalid menu item price', 400);
    }
    await DB.addMenuItem(addMenuItemReq);
    res.send(await DB.getMenu());
  })
);

// getOrders
orderRouter.get(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    let page;
    if (req.query.page !== undefined) {
      page = Number(req.query.page);
      if (!Number.isInteger(page) || page < 1) {
        throw new StatusCodeError('invalid page parameter', 400);
      }
    }
    res.json(await DB.getOrders(req.user, page));
  })
);

// chaos middleware
orderRouter.post('/', (req, res, next) => {
  if (isChaosEndpointEnabled() && enableChaos && Math.random() < 0.5) {
    metrics.recordPizzaPurchase(false, 0, 0, 0);
    throw new StatusCodeError('Chaos monkey', 500);
  }
  next();
});

// createOrder
orderRouter.post(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    const orderReq = req.body;
    if (!Array.isArray(orderReq.items) || orderReq.items.length === 0) {
      throw new StatusCodeError('order must contain at least one item', 400);
    }

    const menu = await DB.getMenu();
    const menuById = new Map(menu.map((item) => [Number(item.id), item]));
    const validatedItems = orderReq.items.map((item) => {
      if (!item || typeof item !== 'object') {
        throw new StatusCodeError('invalid order item', 400);
      }
      const menuItem = menuById.get(Number(item.menuId));
      if (!menuItem) {
        throw new StatusCodeError(`unknown menu item ${item.menuId}`, 400);
      }
      const price = Number(menuItem.price);
      if (!Number.isFinite(price) || price < 0) {
        throw new StatusCodeError('invalid menu item price', 500);
      }
      return {
        menuId: menuItem.id,
        description: menuItem.title,
        price,
      };
    });

    const sanitizedOrderReq = {
      franchiseId: orderReq.franchiseId,
      storeId: orderReq.storeId,
      items: validatedItems,
    };

    const order = await DB.addDinerOrder(req.user, sanitizedOrderReq);
    const pizzaCount = validatedItems.length;
    const totalPrice = validatedItems.reduce((sum, item) => sum + item.price, 0);

    const factoryStart = Date.now();
    const factoryReqBody = { diner: { id: req.user.id, name: req.user.name, email: req.user.email }, order };
    try {
      const r = await fetch(`${config.factory.url}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${config.factory.apiKey}` },
        body: JSON.stringify(factoryReqBody),
      });
      const factoryLatency = Date.now() - factoryStart;
      const j = await r.json();
      logger.factoryLogger(req.user, factoryReqBody, j, r.status);
      if (r.ok) {
        metrics.recordPizzaPurchase(true, pizzaCount, totalPrice, factoryLatency);
        res.send({ order, followLinkToEndChaos: j.reportUrl, jwt: j.jwt });
      } else {
        metrics.recordPizzaPurchase(false, pizzaCount, 0, factoryLatency);
        res.status(500).send({ message: 'Failed to fulfill order at factory', followLinkToEndChaos: j.reportUrl });
      }
    } catch (err) {
      const factoryLatency = Date.now() - factoryStart;
      logger.factoryLogger(req.user, factoryReqBody, { error: err.message }, 500);
      metrics.recordPizzaPurchase(false, pizzaCount, 0, factoryLatency);
      throw err;
    }
  })
);

module.exports = orderRouter;
