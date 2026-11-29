// -----------
// -------------- 

 const verifyWebHookData = (webhookData, paymentAttempt) => {
    const paymentEntity = webhookData?.payload?.payment?.entity;

    if (!paymentEntity) {
        throw new AppError(400, "Invalid Webhook Payload");
    }

    const {
        id,
        order_id,
        amount,
        currency,
        status,
        captured
    } = paymentEntity;

    if (!id || !order_id) {
        throw new AppError(400, "Payment Details Missing");
    }

    if (status !== "captured" || captured !== true) {
        throw new AppError(400, "Payment Is Not Captured");
    }

    if (amount !== paymentAttempt.amountPaise) {
        throw new AppError(400, "Payment Amount Mismatch");
    }

    if (currency !== paymentAttempt.currency) {
        throw new AppError(400, "Payment Currency Mismatch");
    }

    if (order_id !== paymentAttempt.providerOrderId) {
        throw new AppError(400, "Payment Order ID Mismatch");
    }

    return {
        razorpayPaymentId: id,
        razorpayOrderId: order_id
    };
};
export default verifyWebHookData;