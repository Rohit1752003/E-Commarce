import refundService from "../services/refund.service.js";

import Payment from "../models/payment.model.js";

const refund = async () => {
      const payments = await Payment.find({
      refundStatus: { $in: ["pending", "failed"] },
      recoveryStatus: "refund_pending",
      status: "paid",
      paymentMethod : "online",
      provider : "razorpay"
    });
    for (const payment of payments) {
        try {
            await refundService(payment._id);
        } catch (err) {
            console.error(
                `Failed to expire order ${order._id}:`,
                err.message
            );
        }
    }
    try{
        await refundService;

    }catch(err){
        throw err
    }
     setTimeout(run, 150000);
};

export default refund;