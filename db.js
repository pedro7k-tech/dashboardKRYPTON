require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { DatabaseSync } = require('node:sqlite');

const MONGODB_URI = process.env.MONGODB_URI;
const useMongoDB = !!MONGODB_URI;
let isConnected = false;

// --- CONFIGURAÇÃO DO BANCO DE DADOS LOCAL SQLITE ---
const SQLITE_FILE = path.join(__dirname, 'krypton.db');
let sqliteDb;

try {
    sqliteDb = new DatabaseSync(SQLITE_FILE);
    console.log('📦 Banco de dados local SQLite inicializado com sucesso.');
    
    // Inicialização das tabelas no SQLite
    sqliteDb.exec(`
        CREATE TABLE IF NOT EXISTS leads (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            phone TEXT NOT NULL,
            device TEXT NOT NULL,
            service_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            city TEXT NOT NULL,
            createdAt TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS finance (
            id TEXT PRIMARY KEY,
            description TEXT NOT NULL,
            amount REAL NOT NULL,
            type TEXT NOT NULL,
            method TEXT NOT NULL DEFAULT 'PIX',
            date TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS goals (
            month TEXT PRIMARY KEY,
            target REAL NOT NULL
        );
    `);
} catch (e) {
    console.error('❌ Erro crítico ao inicializar o banco de dados SQLite local:', e.message);
}

// Arquivos JSON locais para migração inicial
const DATA_FILE = path.join(__dirname, 'leads.json');
const FINANCE_FILE = path.join(__dirname, 'finance.json');
const GOALS_FILE = path.join(__dirname, 'goals.json');

// Função de migração de dados antigos do JSON para o SQLite
const migrateJsonToSqlite = () => {
    try {
        if (!sqliteDb) return;

        // Migração de Leads
        const leadsCount = sqliteDb.prepare("SELECT COUNT(*) as count FROM leads").get().count;
        if (leadsCount === 0 && fs.existsSync(DATA_FILE)) {
            const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8') || '[]');
            if (data.length > 0) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO leads (id, name, phone, device, service_type, status, city, createdAt)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `);
                for (const item of data) {
                    stmt.run(item.id, item.name, item.phone, item.device, item.service_type, item.status || 'pending', item.city, item.createdAt);
                }
                console.log(`✅ Migração SQLite: ${data.length} leads importados do JSON.`);
            }
        }

        // Migração de Finanças
        const financeCount = sqliteDb.prepare("SELECT COUNT(*) as count FROM finance").get().count;
        if (financeCount === 0 && fs.existsSync(FINANCE_FILE)) {
            const data = JSON.parse(fs.readFileSync(FINANCE_FILE, 'utf8') || '[]');
            if (data.length > 0) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO finance (id, description, amount, type, method, date)
                    VALUES (?, ?, ?, ?, ?, ?)
                `);
                for (const item of data) {
                    stmt.run(item.id, item.description, parseFloat(item.amount), item.type, item.method || 'PIX', item.date);
                }
                console.log(`✅ Migração SQLite: ${data.length} registros financeiros importados do JSON.`);
            }
        }

        // Migração de Metas
        const goalsCount = sqliteDb.prepare("SELECT COUNT(*) as count FROM goals").get().count;
        if (goalsCount === 0 && fs.existsSync(GOALS_FILE)) {
            const data = JSON.parse(fs.readFileSync(GOALS_FILE, 'utf8') || '{}');
            const entries = Object.entries(data);
            if (entries.length > 0) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO goals (month, target)
                    VALUES (?, ?)
                `);
                for (const [month, target] of entries) {
                    stmt.run(month, parseFloat(target));
                }
                console.log(`✅ Migração SQLite: ${entries.length} metas importadas do JSON.`);
            }
        }
    } catch (e) {
        console.warn('⚠️ Alerta de migração: Não foi possível migrar os dados antigos para o SQLite.', e.message);
    }
};

// Executar migração inicial
migrateJsonToSqlite();

// --- MODELAGEM MONGODB (Para nuvem/produção) ---
const LeadSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    device: { type: String, required: true },
    service_type: { type: String, required: true },
    status: { type: String, default: 'pending' },
    city: { type: String, required: true },
    createdAt: { type: String, default: () => new Date().toISOString() }
}, { versionKey: false });

const FinanceSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    description: { type: String, required: true },
    amount: { type: Number, required: true },
    type: { type: String, required: true },
    method: { type: String, default: 'PIX' },
    date: { type: String, default: () => new Date().toISOString() }
}, { versionKey: false });

const GoalSchema = new mongoose.Schema({
    month: { type: String, required: true, unique: true },
    target: { type: Number, required: true }
}, { versionKey: false });

const LeadModel = mongoose.models.Lead || mongoose.model('Lead', LeadSchema);
const FinanceModel = mongoose.models.Finance || mongoose.model('Finance', FinanceSchema);
const GoalModel = mongoose.models.Goal || mongoose.model('Goal', GoalSchema);

if (useMongoDB) {
    console.log('🔌 Tentando estabelecer conexão com o MongoDB Atlas...');
    
    mongoose.connect(MONGODB_URI, {
        serverSelectionTimeoutMS: 5000
    })
    .then(() => {
        console.log('✅ Conexão com o MongoDB Atlas estabelecida com sucesso!');
        isConnected = true;
    })
    .catch(err => {
        console.error('❌ Falha crítica de conexão com o MongoDB:', err.message);
        console.log('⚠️ O sistema tentará operar no modo local com SQLite.');
    });
}

// Abstração de Banco de Dados com chaveamento dinâmico em tempo de execução
const db = {
    leads: {
        getAll: async () => {
            if (useMongoDB && isConnected) {
                try {
                    return await LeadModel.find({}).sort({ createdAt: -1 }).lean();
                } catch (e) {
                    console.error('Erro de leitura no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("SELECT * FROM leads ORDER BY createdAt DESC");
                return stmt.all();
            }
            return [];
        },
        add: async (lead) => {
            if (useMongoDB && isConnected) {
                try {
                    const newLead = new LeadModel(lead);
                    await newLead.save();
                    return newLead.toObject();
                } catch (e) {
                    console.error('Erro de gravação no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO leads (id, name, phone, device, service_type, status, city, createdAt)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `);
                stmt.run(lead.id, lead.name, lead.phone, lead.device, lead.service_type, lead.status || 'pending', lead.city, lead.createdAt);
                return lead;
            }
            return lead;
        },
        updateStatus: async (id, status) => {
            if (useMongoDB && isConnected) {
                try {
                    return await LeadModel.findOneAndUpdate(
                        { id: id },
                        { status: status },
                        { new: true }
                    ).lean();
                } catch (e) {
                    console.error('Erro de atualização no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("UPDATE leads SET status = ? WHERE id = ?");
                stmt.run(status, id);
                const selectStmt = sqliteDb.prepare("SELECT * FROM leads WHERE id = ?");
                return selectStmt.get(id);
            }
            return null;
        },
        delete: async (id) => {
            if (useMongoDB && isConnected) {
                try {
                    await LeadModel.deleteOne({ id: id });
                    return;
                } catch (e) {
                    console.error('Erro de exclusão no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("DELETE FROM leads WHERE id = ?");
                stmt.run(id);
            }
        }
    },
    finance: {
        getAll: async () => {
            if (useMongoDB && isConnected) {
                try {
                    return await FinanceModel.find({}).sort({ date: -1 }).lean();
                } catch (e) {
                    console.error('Erro ao ler finanças do MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("SELECT * FROM finance ORDER BY date DESC");
                return stmt.all();
            }
            return [];
        },
        add: async (tx) => {
            if (useMongoDB && isConnected) {
                try {
                    const newTx = new FinanceModel(tx);
                    await newTx.save();
                    return newTx.toObject();
                } catch (e) {
                    console.error('Erro ao salvar finanças no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO finance (id, description, amount, type, method, date)
                    VALUES (?, ?, ?, ?, ?, ?)
                `);
                stmt.run(tx.id, tx.description, tx.amount, tx.type, tx.method || 'PIX', tx.date);
                return tx;
            }
            return tx;
        },
        delete: async (id) => {
            if (useMongoDB && isConnected) {
                try {
                    await FinanceModel.deleteOne({ id: id });
                    return;
                } catch (e) {
                    console.error('Erro ao excluir finanças do MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("DELETE FROM finance WHERE id = ?");
                stmt.run(id);
            }
        }
    },
    goals: {
        getAll: async () => {
            if (useMongoDB && isConnected) {
                try {
                    const goals = await GoalModel.find({}).lean();
                    return goals.reduce((acc, curr) => {
                        acc[curr.month] = curr.target;
                        return acc;
                    }, {});
                } catch (e) {
                    console.error('Erro ao ler metas do MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare("SELECT * FROM goals");
                const rows = stmt.all();
                return rows.reduce((acc, curr) => {
                    acc[curr.month] = curr.target;
                    return acc;
                }, {});
            }
            return {};
        },
        set: async (month, target) => {
            if (useMongoDB && isConnected) {
                try {
                    await GoalModel.findOneAndUpdate(
                        { month: month },
                        { target: target },
                        { upsert: true, new: true }
                    );
                    return await db.goals.getAll();
                } catch (e) {
                    console.error('Erro ao salvar metas no MongoDB, recorrendo ao SQLite local:', e.message);
                }
            }
            if (sqliteDb) {
                const stmt = sqliteDb.prepare(`
                    INSERT INTO goals (month, target)
                    VALUES (?, ?)
                    ON CONFLICT(month) DO UPDATE SET target = excluded.target
                `);
                stmt.run(month, target);
                return await db.goals.getAll();
            }
            return {};
        }
    }
};

module.exports = db;
