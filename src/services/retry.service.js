
import Order from "../models/order.model.js";
import Payment from "../models/payment.model.js";
import Product from "../models/product.model.js";
import verifySignature from "./verify.webhook.service.js";
import AppError from "../utils/apiError.js";
import mongoose from "mongoose";
import PaymentAttempt from "../models/payment_Attempt.model.js";
import WebhookEvent from "../models/webhookEvent.model.js";
import verifyWebHookData from "../helper/verifyWebhookData.js";

const CAPTUREABLE_ATTEMPT_STATUSES = [
  "failed",
  "pending",
  "expired",
  "created",
];

const findProcessedEvent = (eventId) =>
  WebhookEvent.findOne({
    eventId,
    provider: "razorpay",
    status: "processed",
  });

const findEvent = (eventId) =>
  WebhookEvent.findOne({
    eventId,
    provider: "razorpay",
  });

const saveProcessingEvent = async (eventId, eventType, session) => {
  const event = new WebhookEvent({
    eventId,
    provider: "razorpay",
    eventType,
    status: "processing",
  });

  await event.save({ session });
  return event;
};

const markEventProcessed = async (eventId, session) => {
  const result = await WebhookEvent.updateOne(
    {
      eventId,
      provider: "razorpay",
      status: "processing",
    },
    {
      $set: {
        status: "processed",
        processedAt: new Date(),
      },
    },
    { session },
  );

  if (result.matchedCount !== 1) {
    throw new AppError(409, "Webhook event state could not be updated");
  }
};

const captureAttempt = ({
  paymentAttempt,
  razorpayOrderId,
  razorpayPaymentId,
  session,
}) =>
  PaymentAttempt.findOneAndUpdate(
    {
      _id: paymentAttempt._id,
      provider: "razorpay",
      providerOrderId: razorpayOrderId,
      status: { $in: CAPTUREABLE_ATTEMPT_STATUSES },
    },
    {
      $set: {
        status: "captured",
        providerPaymentId: razorpayPaymentId,
        capturedAt: new Date(),
      },
      $unset: {
        expiresAt: 1,
      },
    },
    { new: true, runValidators: true, session },
  );

const queueRefundForCapturedPayment = async ({
  session,
  eventId,
  eventType,
  paymentAttempt,
  payment,
  razorpayOrderId,
  razorpayPaymentId,
}) => {
  session.startTransaction();

  try {
    await saveProcessingEvent(eventId, eventType, session);

    const freshAttempt = await PaymentAttempt.findById(
      paymentAttempt._id,
    ).session(session);

    if (!freshAttempt) {
      throw new AppError(404, "Payment attempt not found");
    }

    if (freshAttempt.status === "captured") {
      if (freshAttempt.providerPaymentId !== razorpayPaymentId) {
        throw new AppError(
          409,
          "Payment attempt was captured with a different payment ID",
        );
      }
    } else {
      const capturedAttempt = await captureAttempt({
        paymentAttempt: freshAttempt,
        razorpayOrderId,
        razorpayPaymentId,
        session,
      });

      if (!capturedAttempt) {
        throw new AppError(
          409,
          "Payment attempt state changed during recovery",
        );
      }
    }

    const refundPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        order: paymentAttempt.order,
        status: { $in: ["failed", "pending", "paid"] },
        recoveryStatus: "pending",
      },
      {
        $set: {
          status: "paid",
          recoveryStatus: "refund_pending",
          refundStatus: "pending",
        },
      },
      { new: true, runValidators: true, session },
    );

    if (!refundPayment) {
      throw new AppError(409, "Payment state changed during recovery");
    }

    await markEventProcessed(eventId, session);

    await session.commitTransaction();

    return { recovered: false, refundPending: true };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }

    throw error;
  }
};

const isStockRecoveryFailure = (error) =>
  error !== null &&
  typeof error === "object" &&
  error.recoveryCode === "RECOVERY_NOT_POSSIBLE";

const orderAgain = async (req) => {
  const rawBody = req.body;

  if (!Buffer.isBuffer(rawBody) && typeof rawBody !== "string") {
    throw new AppError(
      400,
      "Webhook request must preserve the raw request body",
    );
  }

  await verifySignature(req);

  let webhookData;

  try {
    webhookData = JSON.parse(
      Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody,
    );
  } catch {
    throw new AppError(400, "Invalid webhook payload");
  }

  if (webhookData.event !== "payment.captured") {
    return { ignored: true };
  }

  const entity = webhookData.payload?.payment?.entity;

  if (!entity?.id || !entity?.order_id) {
    throw new AppError(400, "Invalid payment payload");
  }

  const eventId = req.get("x-razorpay-event-id");

  if (typeof eventId !== "string" || !eventId.trim()) {
    throw new AppError(400, "Webhook event ID missing");
  }

  const normalizedEventId = eventId.trim();

  const existingEvent = await findEvent(normalizedEventId);

  if (existingEvent?.status === "processed") {
    return { ignored: true };
  }

  if (existingEvent?.status === "processing") {
    throw new AppError(409, "Webhook event is already being processed");
  }

  const paymentAttempt = await PaymentAttempt.findOne({
    provider: "razorpay",
    providerOrderId: entity.order_id,
  });

  if (!paymentAttempt) {
    throw new AppError(404, "Payment attempt not found");
  }

  const { razorpayPaymentId, razorpayOrderId } = verifyWebHookData(
    webhookData,
    paymentAttempt,
  );

  const [payment, order] = await Promise.all([
    Payment.findOne({
      _id: paymentAttempt.payment,
      order: paymentAttempt.order,
    }),
    Order.findById(paymentAttempt.order),
  ]);

  if (!payment || !order) {
    throw new AppError(404, "Payment or order not found");
  }

  if (
    paymentAttempt.status === "captured" &&
    paymentAttempt.providerPaymentId !== razorpayPaymentId
  ) {
    throw new AppError(
      409,
      "Payment attempt was captured with a different payment ID",
    );
  }

  if (
    paymentAttempt.status === "captured" &&
    payment.status === "paid" &&
    ["fulfilled", "refund_pending", "refunded"].includes(
      payment.recoveryStatus,
    )
  ) {
    return { ignored: true };
  }

  if (
    paymentAttempt.status === "captured" &&
    payment.status === "paid" &&
    order.paymentStatus === "paid" &&
    payment.recoveryStatus === "fulfilled"
  ) {
    return { ignored: true };
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    await saveProcessingEvent(
      normalizedEventId,
      webhookData.event,
      session,
    );

    const freshAttempt = await PaymentAttempt.findById(
      paymentAttempt._id,
    ).session(session);

    if (!freshAttempt) {
      throw new AppError(404, "Payment attempt not found");
    }

    if (freshAttempt.status === "captured") {
      if (freshAttempt.providerPaymentId !== razorpayPaymentId) {
        throw new AppError(
          409,
          "Payment attempt was captured with a different payment ID",
        );
      }
    } else {
      const updatedAttempt = await captureAttempt({
        paymentAttempt: freshAttempt,
        razorpayOrderId,
        razorpayPaymentId,
        session,
      });

      if (!updatedAttempt) {
        throw new AppError(
          409,
          "Payment attempt state changed during recovery",
        );
      }
    }

    for (const item of order.items) {
      const product = await Product.findOneAndUpdate(
        {
          _id: item.product,
          isActive: true,
          stock: { $gte: item.quantity },
        },
        { $inc: { stock: -item.quantity } },
        { new: true, session },
      );

      if (!product) {
        const error = new AppError(
          409,
          "Insufficient stock to recover order",
        );

        error.recoveryCode = "RECOVERY_NOT_POSSIBLE";

        throw error;
      }
    }

    const updatedPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        order: order._id,
        status: { $in: ["failed", "pending", "paid"] },
        recoveryStatus: "pending",
      },
      {
        $set: {
          status: "paid",
          recoveryStatus: "fulfilled",
        },
      },
      { new: true, runValidators: true, session },
    );

    if (!updatedPayment) {
      throw new AppError(409, "Payment state changed during recovery");
    }

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        paymentMethod: "online",
        paymentStatus: "failed",
        orderStatus: "expired",
      },
      {
        $set: {
          paymentStatus: "paid",
          orderStatus: "confirmed",
        },
      },
      { new: true, runValidators: true, session },
    );

    if (!updatedOrder) {
      throw new AppError(409, "Order state changed during recovery");
    }

    await markEventProcessed(normalizedEventId, session);

    await session.commitTransaction();

    return { order: updatedOrder, payment: updatedPayment };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }

    if (isStockRecoveryFailure(error)) {
      try {
        return await queueRefundForCapturedPayment({
          session,
          eventId: normalizedEventId,
          eventType: webhookData.event,
          paymentAttempt,
          payment,
          razorpayOrderId,
          razorpayPaymentId,
        });
      } catch (refundError) {
        if (await findProcessedEvent(normalizedEventId)) {
          return { ignored: true };
        }

        throw refundError;
      }
    }

    if (await findProcessedEvent(normalizedEventId)) {
      return { ignored: true };
    }

    throw error;
  } finally {
    await session.endSession();
  }
};

export default orderAgain;
