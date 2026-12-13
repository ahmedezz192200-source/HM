CREATE DATABASE IF NOT EXISTS hm_b2b
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE hm_b2b;

CREATE TABLE IF NOT EXISTS clients (
  id VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(254) NULL,
  phone VARCHAR(24) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  status ENUM('pending', 'active', 'suspended', 'rejected') NOT NULL DEFAULT 'pending',
  tier ENUM('pharmacies', 'wholesale', 'retail', 'list', 'companies') NOT NULL DEFAULT 'list',
  force_password_change TINYINT(1) NOT NULL DEFAULT 0,
  rejection_reason VARCHAR(500) NOT NULL DEFAULT '',
  created_at DATE NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_clients_email (email),
  UNIQUE KEY uq_clients_phone (phone),
  KEY idx_clients_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS categories (
  name VARCHAR(191) NOT NULL,
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(100) NOT NULL,
  sku VARCHAR(191) NOT NULL,
  name VARCHAR(255) NOT NULL,
  category VARCHAR(191) NOT NULL DEFAULT '',
  stock DECIMAL(12,3) NOT NULL DEFAULT 0,
  stock_unlimited TINYINT(1) NOT NULL DEFAULT 0,
  consumer_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  price_pharmacies DECIMAL(14,2) NOT NULL DEFAULT 0,
  price_wholesale DECIMAL(14,2) NOT NULL DEFAULT 0,
  price_retail DECIMAL(14,2) NOT NULL DEFAULT 0,
  price_list DECIMAL(14,2) NOT NULL DEFAULT 0,
  price_companies DECIMAL(14,2) NOT NULL DEFAULT 0,
  published TINYINT(1) NOT NULL DEFAULT 1,
  available TINYINT(1) NOT NULL DEFAULT 1,
  product_data LONGTEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_sku (sku),
  KEY idx_products_category (category),
  KEY idx_products_published_available (published, available)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS orders (
  id VARCHAR(64) NOT NULL,
  woo_order_id VARCHAR(64) NULL,
  client_id VARCHAR(64) NOT NULL,
  client_name VARCHAR(120) NOT NULL,
  phone VARCHAR(24) NOT NULL,
  email VARCHAR(254) NULL,
  status ENUM('pending', 'confirmed', 'shipped', 'delivered', 'cancelled') NOT NULL DEFAULT 'pending',
  total DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  confirmed_at DATE NULL,
  invoice_number VARCHAR(100) NULL,
  address VARCHAR(500) NOT NULL,
  notes VARCHAR(1000) NOT NULL DEFAULT '',
  items LONGTEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_woo_order_id (woo_order_id),
  KEY idx_orders_client_created (client_id, created_at),
  KEY idx_orders_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(64) NOT NULL,
  audience ENUM('admin', 'client', 'clients') NOT NULL,
  recipient_id VARCHAR(64) NULL,
  message VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_notifications_audience_created (audience, created_at),
  KEY idx_notifications_recipient_created (recipient_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) NOT NULL,
  actor VARCHAR(120) NOT NULL,
  entity VARCHAR(191) NOT NULL,
  field VARCHAR(191) NOT NULL,
  old_value TEXT NOT NULL,
  new_value TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
