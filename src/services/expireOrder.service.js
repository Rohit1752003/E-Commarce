import Product from "../models/product.model.js";
import Order from "../models/order.model.js";
import Payment from "../models/payment.model.js";
import PaymentAttempt from "../models/payment_Attempt.model.js";
import AppError from "../utils/apiError.js";
import mongoose from "mongoose";

const expireOrderService = async (orderId) => {
    const session = await mongoose.startSession();

    try {
        session.startTransaction();

        const now = new Date();

        // 1. Atomically claim the order for expiration.
        const order = await Order.findOneAndUpdate(
            {
                _id: orderId,
                paymentMethod: "online",
                orderStatus: "pending",
                paymentStatus: "pending",
                paymentDeadline: { $lte: now }
            },
            {
                $set: {
                    orderStatus: "expired",
                    paymentStatus: "failed"
                }
            },
            {
                new: true,
                session
            }
        );

        if (!order) {
            throw new AppError(409, "Order is no longer eligible for expiration");
        }

        // 2. Expire the parent Payment, provided no attempt
        // creation operation currently holds its lock.
        const payment = await Payment.findOneAndUpdate(
            {
                order: order._id,
                status: "pending",
                $or: [
                    { attemptCreationLockUntil: null },
                    { attemptCreationLockUntil: { $lte: now } }
                ]
            },
            {
                $set: {
                    status: "failed"
                },
                $unset: {
                    attemptCreationToken: 1,
                    attemptCreationLockUntil: 1
                }
            },
            {
                new: true,
                session
            }
        );

        if (!payment) {
            throw new AppError(409, "Payment is not eligible for expiration");
        }
        // Prevent expiration if any payment attempt was already captured.
const capturedAttempt = await PaymentAttempt.findOne({
    payment: payment._id,
    status: "captured"
}).session(session);

if (capturedAttempt) {
    throw new AppError(
        409,
        "A payment attempt is already captured. Reconciliation required."
    );
}

        // 3. Expire only attempts that are still awaiting payment.
        // Do not change already captured attempts.
        await PaymentAttempt.updateMany(
            {
                payment: payment._id,
                status: { $in: ["created", "pending"] }
            },
            {
                $set: {
                    status: "expired"
                },
                $unset: {
                    expiresAt: 1
                }
            },
            { session }
        );

        // 4. Restore reserved stock.
        for (const item of order.items) {
            const product = await Product.findOneAndUpdate(
                {
                    _id: item.product
                },
                {
                    $inc: {
                        stock: item.quantity
                    }
                },
                {
                    new: true,
                    session
                }
            );

            if (!product) {
                throw new AppError(404, "Product not found while restoring stock");
            }
        }

        await session.commitTransaction();

        return { order, payment };

    } catch (err) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }

        throw err;

    } finally {
        await session.endSession();
    }
};

export default expireOrderService;