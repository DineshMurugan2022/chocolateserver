import { v2 as cloudinary } from 'cloudinary';
import { config } from '../config.js';

cloudinary.config({
  cloud_name: config.cloudinary.cloud_name || '',
  api_key: config.cloudinary.api_key || '',
  api_secret: config.cloudinary.api_secret || '',
  secure: true
});

export const uploadImage = async (fileBuffer: Buffer) => {
  try {
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {},
        (error, result) => {
          if (error) reject(error);
          else resolve(result?.secure_url);
        }
      );
      uploadStream.end(fileBuffer);
    });
  } catch (error) {
    console.error('Cloudinary Upload Error:', error);
    throw error;
  }
};

export default cloudinary;
