CREATE TABLE IF NOT EXISTS ai_conversations (
  id CHAR(36) PRIMARY KEY,
  user_id INT NOT NULL,
  title VARCHAR(180) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ai_conversations_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  conversation_id CHAR(36) NOT NULL,
  role ENUM('user', 'assistant', 'system') NOT NULL,
  content TEXT NOT NULL,
  metadata JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ai_messages_conversation FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
  INDEX idx_ai_messages_conversation_created (conversation_id, created_at)
);

CREATE TABLE IF NOT EXISTS agent_workflows (
  id CHAR(36) PRIMARY KEY,
  conversation_id CHAR(36) NOT NULL,
  user_id INT NOT NULL,
  user_request TEXT NOT NULL,
  intent VARCHAR(60) NULL,
  current_agent VARCHAR(80) NOT NULL DEFAULT 'supervisor',
  status VARCHAR(40) NOT NULL DEFAULT 'running',
  approval_status VARCHAR(40) NOT NULL DEFAULT 'not_required',
  retry_count INT NOT NULL DEFAULT 0,
  proposed_action JSON NULL,
  final_response TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  CONSTRAINT fk_agent_workflows_conversation FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
  CONSTRAINT fk_agent_workflows_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_agent_workflows_user_created (user_id, created_at),
  INDEX idx_agent_workflows_status (status)
);

CREATE TABLE IF NOT EXISTS action_proposals (
  id CHAR(36) PRIMARY KEY,
  workflow_id CHAR(36) NOT NULL,
  user_id INT NOT NULL,
  operation ENUM('create_booking', 'cancel_booking', 'reschedule_booking') NOT NULL,
  payload JSON NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  idempotency_key VARCHAR(100) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  executed_at DATETIME NULL,
  result JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_action_proposals_workflow FOREIGN KEY (workflow_id) REFERENCES agent_workflows(id) ON DELETE CASCADE,
  CONSTRAINT fk_action_proposals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_action_proposals_status_expiry (status, expires_at)
);

CREATE TABLE IF NOT EXISTS agent_execution_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  workflow_id CHAR(36) NOT NULL,
  agent_name VARCHAR(80) NOT NULL,
  event_type VARCHAR(60) NOT NULL,
  status VARCHAR(30) NOT NULL,
  tool_name VARCHAR(100) NULL,
  sanitized_input JSON NULL,
  result JSON NULL,
  duration_ms INT NULL,
  error_message TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_agent_execution_logs_workflow FOREIGN KEY (workflow_id) REFERENCES agent_workflows(id) ON DELETE CASCADE,
  INDEX idx_agent_execution_logs_workflow_created (workflow_id, created_at)
);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  workflow_id CHAR(36) NULL,
  type VARCHAR(50) NOT NULL,
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notifications_workflow FOREIGN KEY (workflow_id) REFERENCES agent_workflows(id) ON DELETE SET NULL,
  INDEX idx_notifications_user_created (user_id, created_at)
);
