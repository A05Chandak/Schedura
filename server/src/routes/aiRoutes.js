import { Router } from "express";
import {
  approveAiProposal,
  createAiProposal,
  createAiWorkflow,
  getAiBooking,
  getAiActivity,
  getAiContext,
  getAiSlots,
  listAiBookings,
  listAiActivity,
  rejectAiProposal,
  updateAiWorkflow
} from "../controllers/aiController.js";
import { requireAiService } from "../middleware/aiServiceAuth.js";

const router = Router();
router.use(requireAiService);
router.get("/context", getAiContext);
router.get("/bookings", listAiBookings);
router.get("/bookings/:id", getAiBooking);
router.get("/slots", getAiSlots);
router.post("/workflows", createAiWorkflow);
router.patch("/workflows/:id", updateAiWorkflow);
router.post("/proposals", createAiProposal);
router.post("/proposals/:id/approve", approveAiProposal);
router.post("/proposals/:id/reject", rejectAiProposal);
router.get("/activity", listAiActivity);
router.get("/activity/:id", getAiActivity);

export default router;
