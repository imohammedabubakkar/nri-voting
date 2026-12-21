import { Router } from 'express';
import { protectAdmin, protectUser } from '../middlewares/authMiddleware.js';
import {
  castVote,
  getVoteDates,
  getResults,
  getDashboardStats,
} from '../controllers/voteController.js';

const router = Router();

router.post('/', protectUser, castVote);
router.get('/dates', protectAdmin, getVoteDates);
router.get('/results', protectAdmin, getResults);
router.get('/stats', protectAdmin, getDashboardStats);

export default router;
