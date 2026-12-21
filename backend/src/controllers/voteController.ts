import { Request, Response, NextFunction } from 'express';
import { Vote } from '../models/Vote.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { ElectionSchedule } from '../models/ElectionSchedule.js';
import { AuthenticatedRequest } from '../middlewares/authMiddleware.js';
import { config } from '../config/index.js';
import { isElectionActiveInCountry } from '../utils/timezone.js';
import { hashVoter } from '../utils/voterHash.js';

const VOTE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Cast a vote
export async function castVote(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { candidateId, electionType } = req.body;

    if (!candidateId || !electionType || !['assembly', 'parliament'].includes(electionType)) {
      res.status(400).json({
        success: false,
        message: 'Valid candidateId and electionType ("assembly" or "parliament") are required.',
      });
      return;
    }

    // 1. Identify voter (from token or fallback to voterId in body if allowed)
    const voterUserId = req.user?.id || req.body.userId;
    if (!voterUserId) {
      res.status(401).json({ success: false, message: 'Voter authentication required.' });
      return;
    }

    const voter = await User.findById(voterUserId);
    if (!voter) {
      res.status(404).json({ success: false, message: 'Voter profile not found.' });
      return;
    }

    // 2. Verify active election schedule & country-specific time window
    const schedule = await ElectionSchedule.findOne().sort({ createdAt: -1 });
    const votingCountry = req.body.country || voter.country || 'India';
    const votingCity = req.body.city || voter.currentPlace || '';

    const countryCheck = isElectionActiveInCountry(schedule, votingCountry, votingCity, new Date());
    if (!countryCheck.isActive) {
      res.status(403).json({
        success: false,
        message: countryCheck.message,
      });
      return;
    }

    // 3. Enforce the election's repeat-voting setting.
    const voteKey = electionType === 'assembly' ? 'hasVotedAssembly' : 'hasVotedParliament';
    const lastVoteKey = electionType === 'assembly' ? 'lastAssemblyVoteAt' : 'lastParliamentVoteAt';
    const voterHash = hashVoter(voter.aadhaar, electionType);
    const now = new Date();
    const cooldownEndsAt = new Date(now.getTime() - VOTE_COOLDOWN_MS);
    const allowRepeatVoting =
      config.nodeEnv !== 'production' && schedule?.allowRepeatVoting === true;

    if (allowRepeatVoting) {
      const recentVote = await Vote.findOne({
        voterHash,
        electionType,
        votedAt: { $gt: cooldownEndsAt },
      }).select('_id');
      if (recentVote) {
        res.status(400).json({
          success: false,
          message: 'You can cast another test vote 24 hours after your previous vote.',
        });
        return;
      }
    } else {
      const existingVote = await Vote.findOne({ voterHash, electionType }).select('_id');
      if (voter[voteKey] || existingVote) {
        res.status(400).json({
          success: false,
          message: `You have already cast your vote for the ${electionType} election. Duplicate voting is prohibited.`,
        });
        return;
      }
    }

    // 4. Verify candidate exists
    const candidate = await Candidate.findById(candidateId);
    if (!candidate) {
      res.status(404).json({ success: false, message: 'Selected candidate does not exist.' });
      return;
    }

    if (candidate.electionType !== electionType) {
      res.status(400).json({
        success: false,
        message: `Candidate belongs to ${candidate.electionType} election, not ${electionType}.`,
      });
      return;
    }

    // Claim eligibility atomically so concurrent requests cannot both cast.
    const claimFilter: Record<string, unknown> = { _id: voter._id };
    if (allowRepeatVoting) {
      claimFilter.$or = [
        { [lastVoteKey]: { $exists: false } },
        { [lastVoteKey]: null },
        { [lastVoteKey]: { $lte: cooldownEndsAt } },
      ];
    } else {
      claimFilter[voteKey] = { $ne: true };
    }

    const previousVoteDate = voter[lastVoteKey];
    const previousVotedStatus = voter[voteKey];
    const claimedVoter = await User.findOneAndUpdate(
      claimFilter,
      { $set: { [voteKey]: true, [lastVoteKey]: now } },
      { new: true }
    );
    if (!claimedVoter) {
      res.status(400).json({
        success: false,
        message: allowRepeatVoting
          ? 'You can cast another test vote 24 hours after your previous vote.'
          : `You have already cast your vote for the ${electionType} election. Duplicate voting is prohibited.`,
      });
      return;
    }

    // Record the vote after atomically claiming eligibility.
    try {
      await Vote.create({
        voterHash,
        candidateId: candidate._id,
        electionType,
        state: candidate.state,
        district: candidate.district,
        constituency: candidate.constituency,
        votedAt: now,
      });
    } catch (error) {
      const rollbackUpdate: Record<string, unknown> = {
        $set: { [voteKey]: previousVotedStatus },
      };
      if (previousVoteDate) {
        (rollbackUpdate.$set as Record<string, unknown>)[lastVoteKey] = previousVoteDate;
      } else {
        rollbackUpdate.$unset = { [lastVoteKey]: '' };
      }
      await User.updateOne({ _id: voter._id, [lastVoteKey]: now }, rollbackUpdate);
      throw error;
    }

    res.status(201).json({
      success: true,
      message: `Your vote for ${candidate.name} (${candidate.partyName}) has been successfully cast!`,
      voter: {
        id: voter._id,
        name: voter.name,
        hasVotedAssembly: claimedVoter.hasVotedAssembly,
        hasVotedParliament: claimedVoter.hasVotedParliament,
      },
    });
  } catch (error: any) {
    if (error.code === 11000) {
      res.status(400).json({
        success: false,
        message: 'A vote for this election has already been recorded for this voter.',
      });
      return;
    }
    next(error);
  }
}

// Get election results
export async function getResults(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { electionType, state, district, constituency, date } = req.query;

    const matchQuery: any = {};
    if (electionType && typeof electionType === 'string') matchQuery.electionType = electionType;
    if (state && typeof state === 'string') matchQuery.state = state;
    if (district && typeof district === 'string') matchQuery.district = district;
    if (constituency && typeof constituency === 'string') matchQuery.constituency = constituency;
    // Treat the selected date as an India calendar day, independent of server timezone.
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const dayStart = new Date(`${date}T00:00:00+05:30`);
      if (!Number.isNaN(dayStart.getTime()) && new Date(dayStart.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10) === date) {
        const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
        matchQuery.votedAt = { $gte: dayStart, $lt: dayEnd };
      }
    }

    // Aggregate votes by candidate
    const voteAggregations = await Vote.aggregate([
      { $match: matchQuery },
      {
        $group: {
          _id: {
            candidateId: '$candidateId',
            constituency: '$constituency',
            electionType: '$electionType',
          },
          voteCount: { $sum: 1 },
        },
      },
    ]);

    // Map candidate details
    const candidateIds = voteAggregations.map(v => v._id.candidateId);
    const candidates = await Candidate.find({ _id: { $in: candidateIds } });
    const candidateMap = new Map(candidates.map(c => [c._id.toString(), c]));

    // Format results grouped by constituency
    const resultsByConstituency: Record<string, any> = {};

    for (const v of voteAggregations) {
      const cId = v._id.candidateId.toString();
      const constName = v._id.constituency;
      const type = v._id.electionType;
      const key = `${type}__${constName}`;

      if (!resultsByConstituency[key]) {
        resultsByConstituency[key] = {
          electionType: type,
          constituency: constName,
          totalVotes: 0,
          candidates: [],
        };
      }

      resultsByConstituency[key].totalVotes += v.voteCount;
      const candidateInfo = candidateMap.get(cId);

      resultsByConstituency[key].candidates.push({
        candidateId: cId,
        name: candidateInfo ? candidateInfo.name : 'Unknown Candidate',
        partyName: candidateInfo ? candidateInfo.partyName : 'Unknown Party',
        partyAbbr: candidateInfo ? candidateInfo.partyAbbr : '',
        partySymbol: candidateInfo ? candidateInfo.partySymbol : '',
        partySymbolImage: candidateInfo ? candidateInfo.partySymbolImage : '',
        votes: v.voteCount,
      });
    }

    // Calculate percentage and leading candidate for each constituency
    const formatted = Object.values(resultsByConstituency).map((group: any) => {
      group.candidates.sort((a: any, b: any) => b.votes - a.votes);
      group.candidates.forEach((c: any) => {
        c.percentage = group.totalVotes > 0 ? ((c.votes / group.totalVotes) * 100).toFixed(1) : '0.0';
      });
      group.leadingCandidate = group.candidates[0] || null;
      return group;
    });

    res.json({
      success: true,
      results: formatted,
    });
  } catch (error) {
    next(error);
  }
}

// Get India calendar dates that contain at least one recorded vote.
export async function getVoteDates(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const dates = await Vote.aggregate([
      { $match: { votedAt: { $type: 'date' } } },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$votedAt',
              timezone: '+05:30',
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    res.json({
      success: true,
      dates: dates.map(({ _id }) => _id),
    });
  } catch (error) {
    next(error);
  }
}

// Get admin dashboard stats
export async function getDashboardStats(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const totalRegistered = await User.countDocuments();
    const votesCast = await Vote.countDocuments();
    const schedule = await ElectionSchedule.findOne().sort({ createdAt: -1 });

    const turnout = totalRegistered > 0 ? ((votesCast / totalRegistered) * 100).toFixed(1) : '0.0';

    res.json({
      success: true,
      stats: {
        totalRegistered,
        votesCast,
        turnoutPercentage: turnout,
        schedule,
      },
    });
  } catch (error) {
    next(error);
  }
}
