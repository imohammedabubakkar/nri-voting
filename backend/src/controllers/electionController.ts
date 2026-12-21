import { Request, Response, NextFunction } from 'express';
import { ElectionSchedule } from '../models/ElectionSchedule.js';
import { User } from '../models/User.js';
import { Vote } from '../models/Vote.js';
import { config } from '../config/index.js';

// Helper to determine real-time election status
function computeLiveStatus(schedule: any): 'no_election' | 'not_started' | 'active' | 'ended' {
  if (!schedule || schedule.status !== 'active') return 'no_election';

  try {
    const [year, month, day] = schedule.date.split('-').map(Number);
    const [fromH, fromM] = schedule.fromTime.split(':').map(Number);
    const [toH, toM] = schedule.toTime.split(':').map(Number);

    const now = new Date();
    const start = new Date(year, month - 1, day, fromH, fromM, 0);
    const end = new Date(year, month - 1, day, toH, toM, 0);

    if (now < start) return 'not_started';
    if (now > end) return 'ended';
    return 'active';
  } catch {
    return schedule.status;
  }
}

// Get current schedule and real-time status
export async function getSchedule(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const schedule = await ElectionSchedule.findOne().sort({ createdAt: -1 });

    if (!schedule) {
      res.json({
        success: true,
        schedule: null,
        liveStatus: 'no_election',
        testingOptionsEnabled: config.nodeEnv !== 'production',
      });
      return;
    }

    const liveStatus = computeLiveStatus(schedule);
    if (liveStatus === 'ended' && schedule.status !== 'ended') {
      schedule.status = 'ended';
      await schedule.save();
    }

    res.json({
      success: true,
      schedule,
      liveStatus,
      testingOptionsEnabled: config.nodeEnv !== 'production',
    });
  } catch (error) {
    next(error);
  }
}

// Set or start election schedule
export async function setSchedule(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const {
      date, fromTime, toTime, resultDate, resultTime,
      votingCountry, votingCity, allConstituencies,
      state, district, assemblyConstituency, parliamentConstituency, status, resetVotes,
      allowRepeatVoting,
    } = req.body;

    if (!date || !fromTime || !toTime) {
      res.status(400).json({
        success: false,
        message: 'Election date, start time, and end time are required.',
      });
      return;
    }

    if (allowRepeatVoting === true && config.nodeEnv === 'production') {
      res.status(403).json({
        success: false,
        message: 'Repeat voting is available only in non-production environments for testing.',
      });
      return;
    }

    if (fromTime >= toTime) {
      res.status(400).json({
        success: false,
        message: 'End time must be after start time.',
      });
      return;
    }

    if (votingCountry === 'All Countries' && date && resultDate) {
      const [sy, sm, sd] = date.split('-').map(Number);
      const [ry, rm, rd] = resultDate.split('-').map(Number);
      const startUtc = Date.UTC(sy, sm - 1, sd);
      const resUtc = Date.UTC(ry, rm - 1, rd);
      const diffDays = Math.round((resUtc - startUtc) / (1000 * 60 * 60 * 24));
      if (diffDays < 2) {
        res.status(400).json({
          success: false,
          message: 'For "All Countries" election, the result release date must be after 2 days of the conducting election start date.',
        });
        return;
      }
    }

    const scheduleData = {
      date,
      fromTime,
      toTime,
      resultDate: resultDate || '',
      resultTime: resultTime || '',
      votingCountry: votingCountry || '',
      votingCity: votingCity || '',
      allConstituencies: allConstituencies ?? true,
      allowRepeatVoting: allowRepeatVoting === true,
      state: state || '',
      district: district || '',
      assemblyConstituency: assemblyConstituency || '',
      parliamentConstituency: parliamentConstituency || '',
      startedAt: new Date(),
    };

    let newSchedule;
    if (resetVotes === true) {
      await ElectionSchedule.updateMany({}, { $set: { status: 'ended' } });
      newSchedule = await ElectionSchedule.create({
        ...scheduleData,
        status: 'scheduled',
      });

      await Vote.deleteMany({});
      await User.updateMany({}, {
        $set: {
          hasVotedAssembly: false,
          hasVotedParliament: false,
        },
        $unset: {
          lastAssemblyVoteAt: '',
          lastParliamentVoteAt: '',
        },
      });

      await ElectionSchedule.deleteMany({ _id: { $ne: newSchedule._id } });
      newSchedule.status = status || 'active';
      await newSchedule.save();
    } else {
      await ElectionSchedule.deleteMany({});
      newSchedule = await ElectionSchedule.create({
        ...scheduleData,
        status: status || 'active',
      });
    }

    res.status(201).json({
      success: true,
      message: resetVotes
        ? 'Previous votes and voter eligibility have been reset. Election schedule activated successfully.'
        : 'Election schedule saved and activated successfully.',
      schedule: newSchedule,
    });
  } catch (error) {
    next(error);
  }
}

// Update schedule status (e.g. to 'ended' or 'active')
export async function updateScheduleStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { status } = req.body;

    if (!status || !['scheduled', 'active', 'ended'].includes(status)) {
      res.status(400).json({
        success: false,
        message: 'Valid status is required: scheduled, active, or ended.',
      });
      return;
    }

    const schedule = await ElectionSchedule.findOne().sort({ createdAt: -1 });

    if (!schedule) {
      res.status(404).json({ success: false, message: 'No schedule found to update.' });
      return;
    }

    schedule.status = status;
    await schedule.save();

    res.json({
      success: true,
      message: `Election status updated to "${status}".`,
      schedule,
    });
  } catch (error) {
    next(error);
  }
}

// Clear schedule
export async function deleteSchedule(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await ElectionSchedule.deleteMany({});
    res.json({
      success: true,
      message: 'Election schedule cleared successfully.',
    });
  } catch (error) {
    next(error);
  }
}
