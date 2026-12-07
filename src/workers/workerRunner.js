import worker from '.orderExpiration.worker.js';
import refund from './refundPayment.worker';

const startWorker = () => {
   
    const run = async () => {
        try{
           
            await worker();
            await refund();
  
        }
        catch(err){
            console.error("Error in worker:", err);
        }  
        setTimeout(run, 120000);
    };
    run();
    
}
export default startWorker;