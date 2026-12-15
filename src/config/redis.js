import { createClient } from 'redis';

const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379',
});

// Register error listener (prevents unhandled crashes on network drops)
redisClient.on('error', (err) => {
  console.error('Redis Client Error:', err);
});

redisClient.on('connect', () => {
  console.log('Connected to Redis');
});
redisClient.on('ready', () => {
  console.log('Redis client is ready to use');
});
// Establish the connection immediately
await redisClient.connect(); // dont wait to start the server, connect immediately 

export default redisClient;
