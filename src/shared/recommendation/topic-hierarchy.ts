import { normalizeTextNFC } from '../contracts.js';

// ============================================================================
// Phase F / Section 9 — Hierarchical Topic Matching System
// Maintainable academic taxonomy supporting EN + AR and designed to scale to
// a full knowledge graph later.
// ============================================================================

export interface TopicNode {
  id: string;
  label: string;
  aliases: string[];
  children?: TopicNode[];
}

export const ACADEMIC_TOPIC_TREE: TopicNode[] = [
  {
    id: 'computer-science',
    label: 'Computer Science',
    aliases: ['cs', 'computing', 'علوم الحاسوب', 'الحاسوب'],
    children: [
      {
        id: 'database-systems',
        label: 'Database Systems',
        aliases: ['databases', 'dbms', 'قواعد البيانات'],
        children: [
          {
            id: 'relational-databases',
            label: 'Relational Databases',
            aliases: ['rdbms', 'sql databases', 'قواعد البيانات العلائقية'],
            children: [
              { id: 'sql', label: 'SQL', aliases: ['structured query language', 'queries', 'joins', 'select'] },
              { id: 'indexes', label: 'Indexes', aliases: ['database index', 'b-tree', 'indexing', 'فهرسة'] },
              { id: 'transactions', label: 'Transactions', aliases: ['acid', 'concurrency', 'locking', 'isolation', 'المعاملات'] },
            ],
          },
          {
            id: 'database-design',
            label: 'Database Design',
            aliases: ['schema design', 'تصميم قواعد البيانات'],
            children: [
              { id: 'normalization', label: 'Normalization', aliases: ['1nf', '2nf', '3nf', 'bcnf', 'التطبيع'] },
              { id: 'erd', label: 'ERD', aliases: ['entity relationship diagram', 'er diagram', 'مخطط الكيانات'] },
            ],
          },
        ],
      },
      {
        id: 'algorithms',
        label: 'Algorithms & Data Structures',
        aliases: ['algorithms', 'data structures', 'dsa', 'الخوارزميات', 'هياكل البيانات'],
        children: [
          { id: 'searching', label: 'Binary Search', aliases: ['search algorithm', 'logarithmic', 'sorted array', 'البحث الثنائي'] },
          { id: 'sorting', label: 'Sorting Algorithms', aliases: ['quicksort', 'mergesort', 'heapsort', 'الفرز'] },
          { id: 'graphs', label: 'Graph Algorithms', aliases: ['bfs', 'dfs', 'dijkstra', 'trees', 'الرسوم البيانية'] },
          { id: 'dynamic-programming', label: 'Dynamic Programming', aliases: ['memoization', 'recursion', 'dp', 'البرمجة الديناميكية'] },
          { id: 'complexity', label: 'Time Complexity', aliases: ['big o', 'asymptotic', 'o(log n)', 'التعقيد الزمني'] },
        ],
      },
      {
        id: 'machine-learning',
        label: 'Machine Learning',
        aliases: ['ml', 'ai', 'artificial intelligence', 'تعلم الآلة', 'الذكاء الاصطناعي'],
        children: [
          { id: 'supervised-learning', label: 'Supervised Learning', aliases: ['labeled data', 'التعلم الخاضع للإشراف'] },
          { id: 'unsupervised-learning', label: 'Unsupervised Learning', aliases: ['clustering', 'k-means', 'pca', 'التعلم غير الخاضع للإشراف'] },
          { id: 'classification', label: 'Classification', aliases: ['logistic regression', 'svm', 'decision tree', 'التصنيف'] },
          { id: 'regression', label: 'Regression', aliases: ['linear regression', 'gradient descent', 'الانحدار'] },
          { id: 'neural-networks', label: 'Neural Networks', aliases: ['deep learning', 'backpropagation', 'transformers', 'cnn', 'الشبكات العصبية'] },
          { id: 'model-evaluation', label: 'Model Evaluation', aliases: ['overfitting', 'cross validation', 'precision', 'recall', 'training data'] },
        ],
      },
      {
        id: 'software-engineering',
        label: 'Software Engineering',
        aliases: ['web development', 'programming', 'هندسة البرمجيات', 'تطوير الويب', 'البرمجة'],
        children: [
          { id: 'system-design', label: 'System Design', aliases: ['distributed systems', 'microservices', 'caching', 'load balancing', 'تصميم الأنظمة'] },
          { id: 'clean-architecture', label: 'Clean Architecture', aliases: ['design patterns', 'solid', 'oop', 'البرمجة الكائنية'] },
          { id: 'web-apis', label: 'Web APIs', aliases: ['rest', 'graphql', 'http', 'backend', 'frontend', 'react', 'typescript'] },
          { id: 'cybersecurity', label: 'Cybersecurity & Networks', aliases: ['security', 'networking', 'tcp/ip', 'encryption', 'الأمن السيبراني'] },
        ],
      },
    ],
  },
  {
    id: 'biology',
    label: 'Biology & Life Sciences',
    aliases: ['biology', 'life sciences', 'الأحياء', 'علم الأحياء'],
    children: [
      {
        id: 'photosynthesis',
        label: 'Photosynthesis',
        aliases: ['التمثيل الضوئي', 'البناء الضوئي'],
        children: [
          { id: 'light-reactions', label: 'Light-Dependent Reactions', aliases: ['chlorophyll', 'thylakoid', 'atp synthesis', 'التفاعلات الضوئية', 'الكلوروفيل'] },
          { id: 'calvin-cycle', label: 'Calvin Cycle', aliases: ['carbon fixation', 'rubisco', 'glucose', 'دورة كالفن'] },
          { id: 'chloroplast', label: 'Chloroplast Structure', aliases: ['stroma', 'grana', 'البلاستيدات الخضراء'] },
        ],
      },
      {
        id: 'cell-biology',
        label: 'Cell Biology & Genetics',
        aliases: ['cell', 'genetics', 'dna', 'rna', 'mitosis', 'meiosis', 'بيولوجيا الخلية', 'الوراثة'],
        children: [
          { id: 'cellular-respiration', label: 'Cellular Respiration', aliases: ['glycolysis', 'krebs cycle', 'mitochondria', 'atp', 'التنفس الخلوي'] },
          { id: 'molecular-genetics', label: 'Molecular Genetics', aliases: ['transcription', 'translation', 'crispr', 'protein synthesis'] },
        ],
      },
      {
        id: 'neuroscience',
        label: 'Neuroscience & Psychology',
        aliases: ['neuroscience', 'brain', 'neurons', 'synapse', 'علم الأعصاب'],
      },
    ],
  },
  {
    id: 'mathematics',
    label: 'Mathematics',
    aliases: ['math', 'maths', 'الرياضيات'],
    children: [
      { id: 'calculus', label: 'Calculus & Linear Algebra', aliases: ['calculus', 'derivatives', 'integrals', 'limits', 'التفاضل', 'التكامل'] },
      { id: 'linear-algebra', label: 'Linear Algebra', aliases: ['matrices', 'vectors', 'eigenvalues', 'الجبر الخطي'] },
      { id: 'probability-stats', label: 'Probability & Statistics', aliases: ['statistics', 'bayes', 'distributions', 'الاحتمالات', 'الإحصاء'] },
      { id: 'discrete-math', label: 'Discrete Mathematics', aliases: ['logic', 'combinatorics', 'sets', 'الرياضيات المتقطعة'] },
    ],
  },
  {
    id: 'physics',
    label: 'Physics & Engineering',
    aliases: ['physics', 'engineering', 'الفيزياء', 'الهندسة'],
    children: [
      { id: 'mechanics', label: 'Classical Mechanics', aliases: ['newton', 'kinematics', 'forces', 'momentum', 'الميكانيكا'] },
      { id: 'electromagnetism', label: 'Electromagnetism', aliases: ['circuits', 'maxwell', 'voltage', 'magnetism', 'الكهرومغناطيسية'] },
      { id: 'quantum-physics', label: 'Quantum & Classical Physics', aliases: ['quantum', 'relativity', 'wave function', 'فيزياء الكم'] },
      { id: 'thermodynamics', label: 'Thermodynamics', aliases: ['entropy', 'heat', 'energy', 'الديناميكا الحرارية'] },
    ],
  },
  {
    id: 'chemistry',
    label: 'Chemistry',
    aliases: ['الكيمياء'],
    children: [
      { id: 'organic-chemistry', label: 'Organic Chemistry', aliases: ['hydrocarbons', 'functional groups', 'reactions', 'الكيمياء العضوية'] },
      { id: 'chemical-bonding', label: 'Chemical Bonding', aliases: ['covalent', 'ionic', 'stoichiometry', 'periodic table', 'الروابط الكيميائية'] },
    ],
  },
  {
    id: 'economics',
    label: 'Economics & Finance',
    aliases: ['economics', 'finance', 'الاقتصاد', 'المالية'],
    children: [
      { id: 'microeconomics', label: 'Microeconomics', aliases: ['supply and demand', 'elasticity', 'markets', 'الاقتصاد الجزئي'] },
      { id: 'macroeconomics', label: 'Macroeconomics', aliases: ['gdp', 'inflation', 'monetary policy', 'الاقتصاد الكلي'] },
    ],
  },
];

interface IndexedTopicNode {
  node: TopicNode;
  parentId: string | null;
  ancestors: string[]; // root -> immediate parent
  descendants: string[]; // all child/grandchild IDs
  terms: string[]; // normalized lowercase label + aliases
}

function normalizeTerm(input: string): string {
  return normalizeTextNFC(input)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s+#/-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeText(input: string): string[] {
  return normalizeTextNFC(input)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

const NODE_INDEX = new Map<string, IndexedTopicNode>();

function buildTopicIndex(nodes: TopicNode[], parentId: string | null, ancestors: string[]): string[] {
  const collectedIds: string[] = [];
  for (const node of nodes) {
    const childAncestors = [...ancestors, node.id];
    const descendants = node.children ? buildTopicIndex(node.children, node.id, childAncestors) : [];
    const terms = Array.from(
      new Set([node.label, ...node.aliases].map(normalizeTerm).filter(Boolean)),
    );
    NODE_INDEX.set(node.id, {
      node,
      parentId,
      ancestors,
      descendants,
      terms,
    });
    collectedIds.push(node.id, ...descendants);
  }
  return collectedIds;
}

buildTopicIndex(ACADEMIC_TOPIC_TREE, null, []);

/**
 * Matches free text (document topic, user specialization, or video metadata)
 * to known taxonomy node IDs.
 */
export function resolveTopicNodeIds(text: string): string[] {
  const norm = normalizeTerm(text);
  if (!norm) return [];
  const tokens = new Set(tokenizeText(norm));
  const matched: string[] = [];

  for (const [id, entry] of NODE_INDEX.entries()) {
    let hit = false;
    for (const term of entry.terms) {
      if (term.length >= 3 && norm.includes(term)) {
        hit = true;
        break;
      }
      if (term.length <= 4 && tokens.has(term)) {
        hit = true;
        break;
      }
    }
    if (hit) matched.push(id);
  }

  return matched;
}

export interface TopicMatchEvaluation {
  score: number; // 0..100
  matchType: 'DIRECT_TOPIC' | 'SUBTOPIC' | 'RELATED_TOPIC' | 'NONE';
  matchedTopic: string;
}

/**
 * Evaluates hierarchical topic alignment between a document's primary topic + subtopics
 * and a candidate video's title/description.
 * Direct topic match > Subtopic / ancestor-descendant match > Sibling/related-topic match.
 */
export function evaluateHierarchicalTopicMatch(input: {
  primaryTopic: string;
  subtopics: string[];
  candidateText: string;
}): TopicMatchEvaluation {
  const candidateNorm = normalizeTerm(input.candidateText);
  const candidateTokens = new Set(tokenizeText(candidateNorm));
  const primaryNorm = normalizeTerm(input.primaryTopic);

  if (!candidateNorm || !primaryNorm) {
    return { score: 0, matchType: 'NONE', matchedTopic: input.primaryTopic };
  }

  // 1. Direct primary topic match (exact phrase or strong token coverage)
  if (primaryNorm.length >= 3 && candidateNorm.includes(primaryNorm)) {
    return { score: 100, matchType: 'DIRECT_TOPIC', matchedTopic: input.primaryTopic };
  }

  const primaryTokens = tokenizeText(primaryNorm);
  const primaryTokenRatio =
    primaryTokens.length > 0
      ? primaryTokens.filter((t) => candidateTokens.has(t)).length / primaryTokens.length
      : 0;
  if (primaryTokens.length >= 2 && primaryTokenRatio >= 0.85) {
    return { score: 94, matchType: 'DIRECT_TOPIC', matchedTopic: input.primaryTopic };
  }

  // 2. Explicit document subtopic match
  for (const subtopic of input.subtopics) {
    const subNorm = normalizeTerm(subtopic);
    if (!subNorm) continue;
    if (subNorm.length >= 3 && candidateNorm.includes(subNorm)) {
      return { score: 86, matchType: 'SUBTOPIC', matchedTopic: subtopic };
    }
    const subTokens = tokenizeText(subNorm);
    if (subTokens.length > 0) {
      const ratio = subTokens.filter((t) => candidateTokens.has(t)).length / subTokens.length;
      if (ratio >= 0.75) {
        return { score: 82, matchType: 'SUBTOPIC', matchedTopic: subtopic };
      }
    }
  }

  // 3. Taxonomy hierarchy matching (e.g., Document: "Database Systems", Video: "SQL Indexes")
  const docNodeIds = new Set<string>([
    ...resolveTopicNodeIds(input.primaryTopic),
    ...input.subtopics.flatMap((s) => resolveTopicNodeIds(s)),
  ]);
  const videoNodeIds = resolveTopicNodeIds(input.candidateText);

  if (docNodeIds.size > 0 && videoNodeIds.length > 0) {
    // 3a. Exact same taxonomy node
    for (const vId of videoNodeIds) {
      if (docNodeIds.has(vId)) {
        const label = NODE_INDEX.get(vId)?.node.label ?? input.primaryTopic;
        return { score: 92, matchType: 'DIRECT_TOPIC', matchedTopic: label };
      }
    }

    // 3b. Descendant or ancestor match (e.g. Video is SQL Indexes, Document is Database Systems)
    for (const dId of docNodeIds) {
      const docEntry = NODE_INDEX.get(dId);
      if (!docEntry) continue;
      for (const vId of videoNodeIds) {
        const videoEntry = NODE_INDEX.get(vId);
        if (!videoEntry) continue;
        if (docEntry.descendants.includes(vId)) {
          // Video explains a specific subtopic/leaf inside the document's domain
          const depthDelta = videoEntry.ancestors.length - docEntry.ancestors.length;
          const hierarchyScore = depthDelta <= 1 ? 84 : 78;
          return {
            score: hierarchyScore,
            matchType: 'SUBTOPIC',
            matchedTopic: videoEntry.node.label,
          };
        }
        if (videoEntry.descendants.includes(dId)) {
          // Video covers the parent overview of the document topic
          return {
            score: 74,
            matchType: 'RELATED_TOPIC',
            matchedTopic: videoEntry.node.label,
          };
        }
      }
    }

    // 3c. Sibling / shared-parent related topic
    for (const dId of docNodeIds) {
      const docEntry = NODE_INDEX.get(dId);
      if (!docEntry?.parentId) continue;
      for (const vId of videoNodeIds) {
        const videoEntry = NODE_INDEX.get(vId);
        if (!videoEntry) continue;
        if (videoEntry.parentId === docEntry.parentId) {
          return {
            score: 68,
            matchType: 'RELATED_TOPIC',
            matchedTopic: videoEntry.node.label,
          };
        }
        // Share a non-root ancestor
        const sharedAncestors = docEntry.ancestors.filter((a) => videoEntry.ancestors.includes(a));
        if (sharedAncestors.length > 0) {
          return {
            score: 56,
            matchType: 'RELATED_TOPIC',
            matchedTopic: videoEntry.node.label,
          };
        }
      }
    }
  }

  // 4. Partial lexical overlap fallback on primary topic tokens
  if (primaryTokenRatio > 0) {
    return {
      score: Math.round(primaryTokenRatio * 62),
      matchType: primaryTokenRatio >= 0.5 ? 'RELATED_TOPIC' : 'NONE',
      matchedTopic: input.primaryTopic,
    };
  }

  return { score: 0, matchType: 'NONE', matchedTopic: input.primaryTopic };
}

/**
 * Returns related subtopics/child labels for a given topic to enrich multi-query discovery.
 */
export function getRelatedTopicLabels(topic: string, limit = 4): string[] {
  const nodeIds = resolveTopicNodeIds(topic);
  const labels: string[] = [];
  const seen = new Set<string>([normalizeTerm(topic)]);

  for (const id of nodeIds) {
    const entry = NODE_INDEX.get(id);
    if (!entry) continue;
    for (const child of entry.node.children ?? []) {
      const norm = normalizeTerm(child.label);
      if (!seen.has(norm)) {
        seen.add(norm);
        labels.push(child.label);
      }
      if (labels.length >= limit) return labels;
    }
  }

  return labels;
}
