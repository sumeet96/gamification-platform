import { S3Client } from '@aws-sdk/client-s3';

const globalForS3 = globalThis as unknown as {
  s3: S3Client | undefined;
};

export const s3Client =
  globalForS3.s3 ??
  new S3Client({
    region: process.env.AWS_REGION || 'us-east-2',
    endpoint: process.env.AWS_ENDPOINT_URL_S3,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
    },
    // Force path style is often required for S3-compatible APIs
    forcePathStyle: true,
  });

if (process.env.NODE_ENV !== 'production') globalForS3.s3 = s3Client;
