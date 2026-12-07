import Payment from "../models/payment.model";
import ApiResponse from "../utils/apiResponce.js";
import AppError from "../utils/apiError.js";

  const refundService = async (paymentId) => {
  const payment = await Payment.findOne({
  _id: paymentId,
  refundStatus: { $in: ["pending", "failed"] },
  recoveryStatus: "refund_pending",
  status: "paid",
});

if (!payment) {
  throw new AppError(404, "Payment not found");
}

const paymentAttempt = await PaymentAttempt.findOne({
  payment: payment._id,
  order: payment.order,
  provider: "razorpay",
  status: "captured",
});

if (!paymentAttempt || !paymentAttempt.providerPaymentId) {
  throw new AppError(
    400,
    "Captured payment attempt not found"
  );
}

    let idempotencyKey = payment.refundIdempotencyKey;

  if (!idempotencyKey) {
    idempotencyKey = `refund_${payment._id}_${payment.order}_${payment.refundAttempt }`;

    payment.refundIdempotencyKey = idempotencyKey;
    await payment.save();
  }
  const auth = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
  ).toString("base64");

  const response = await fetch(
    `https://api.razorpay.com/v1/payments/${paymentAttempt.providerPaymentId}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        "X-Refund-Idempotency": payment.refundIdempotencyKey,
      },
      body: JSON.stringify({
        amount: paymentAttempt.amountPaise ,
        receipt: `refund_${payment._id}_${payment.refundAttempt}`,
        notes: { orderId: String(payment.order) },
      }),
    }
  );

  const refund = await response.json();

  if (!response.ok) {
    const err = new AppError(502, refund.error?.description || "Razorpay refund request failed");
    err.retryable = response.status >= 500;
    throw err;
  }
  const update = {
    providerRefundId: refund.id,
  };

  if (refund.status === "processed") {
    update.refundStatus = "processed";
    update.recoveryStatus = "refunded";
     update.status = "refunded";
  }  else if (refund.status === "failed") {
  update.refundStatus = "failed";
  update.recoveryStatus = "refund_pending";
  update.refundAttempt = payment.refundAttempt + 1;
  update.refundIdempotencyKey = null;
}else if (refund.status === "pending") {
    update.refundStatus = "processing";
    update.recoveryStatus = "refund_pending";

  }
  else {
    throw new AppError(
      502,
      `Unexpected Razorpay refund status: ${refund.status}`
    );
  }

  const updatedPayment = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      refundStatus: { $in: ["pending", "failed"] },
      recoveryStatus: "refund_pending",
      status: "paid",
    },
    {
      $set: update,
      
    },
    { new: true }
  );

  if (!updatedPayment) {
    throw new AppError(
      409,
      "Could not update refund state"
    );
  }

  return {
    payment: updatedPayment,
    refund,
  };
  }
  export default refundService;