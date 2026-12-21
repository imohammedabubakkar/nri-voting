import crypto from 'crypto';
import { config } from '../config/index.js';

export function hashVoter(aadhaar: string, electionType: string): string {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${aadhaar.trim().toLowerCase()}_${electionType}`)
    .digest('hex');
}
