import Order from "../models/order.model.js";
import expireOrderService from "../services/expireOrder.service.js";

const worker = async () => {
    const now = new Date();

    const orders = await Order.find({
        paymentMethod: "online",
        orderStatus: "pending",
        paymentDeadline: { $lte: now },
        paymentStatus: "pending"
    })
        .select("_id")
        .sort({ paymentDeadline: 1 })
        .limit(100)
        .lean();

    for (const order of orders) {
        try {
            await expireOrderService(order._id);
        } catch (err) {
            console.error(
                `Failed to expire order ${order._id}:`,
                err.message
            );
        }
    }
};

export default worker;