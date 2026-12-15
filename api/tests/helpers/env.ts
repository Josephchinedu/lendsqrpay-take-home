const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:6378');
redisUrl.pathname = '/15';

process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.TEST_DB_NAME ?? 'lendsqrpay_test';
process.env.REDIS_URL = redisUrl.toString();
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-secret';
process.env.ADJUTOR_BASE_URL = 'http://adjutor.test/v2';
process.env.PROVIDER_WEBHOOK_SECRET = process.env.PROVIDER_WEBHOOK_SECRET ?? 'test-webhook-secret';
