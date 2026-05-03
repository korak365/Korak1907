// Apify SDK - toolkit for building Apify Actors (Read more at https://docs.apify.com/sdk/js/)
import { Actor } from 'apify';
// Crawlee - web scraping and browser automation library (Read more at https://crawlee.dev)
import { CheerioCrawler, Dataset, KeyValueStore } from 'crawlee';
import crypto from 'crypto';

// The init() call configures the Actor for its environment
await Actor.init();

// Structure of input is defined in input_schema.json
const {
    startUrls = [{ url: 'https://substack.com/browse/technology' }],
    maxArticlesToScrape = 50,
    categories = ['technology', 'writing', 'business'],
    minArticleLength = 800,
    maxArticleLength = 10000,
    extractContent = true,
    extractMetadata = true,
    analyzeWritingStyle = true,
    extractStructure = true,
    extractVocabulary = true,
    extractSentences = true,
    extractHeadings = true,
    removePaywall = true,
    includeAuthorInfo = true,
    trackEngagement = true,
    dateRange = 180,
    qualityFilter = true,
    outputFormat = 'json',
} = (await Actor.getInput()) ?? {};

// Proxy configuration
const proxyConfiguration = await Actor.createProxyConfiguration();

// Statistics tracking
const statistics = {
    newslettersFound: 0,
    articlesScraped: 0,
    articlesFiltered: 0,
    totalWords: 0,
    authorsIdentified: 0,
    errors: 0,
    startTime: new Date(),
};

// Global data collections
const authors = new Map();
const articles = [];
const vocabularyIndex = new Map();

// Helper function to calculate readability score (Flesch-Kincaid)
function calculateReadabilityScore(text) {
    const sentences = (text.match(/[.!?]+/g) || []).length;
    const words = text.split(/\s+/).length;
    const syllables = (text.match(/[aeiouy]+/gi) || []).length;

    if (words === 0 || sentences === 0) return 0;

    // Flesch-Kincaid Grade Level
    const grade = 0.39 * (words / sentences) + 11.8 * (syllables / words) - 15.59;
    const clamped = Math.max(0, Math.min(grade, 18));

    if (clamped < 6) return 'Elementary';
    if (clamped < 9) return 'High School';
    if (clamped < 13) return 'College';
    return 'Graduate';
}

// Helper function to analyze writing style
function analyzeWritingStyle(text) {
    const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 0);
    const words = text.split(/\s+/).filter((w) => w.length > 0);

    const avgSentenceLength = words.length / (sentences.length || 1);
    const avgWordLength = words.reduce((sum, w) => sum + w.length, 0) / words.length;

    // Analyze tone indicators
    const exclamations = (text.match(/!/g) || []).length;
    const questions = (text.match(/\?/g) || []).length;
    const quotations = (text.match(/["']/g) || []).length;

    let tone = 'Neutral';
    if (exclamations > words.length * 0.02) tone = 'Enthusiastic';
    if (questions > words.length * 0.01) tone = 'Inquisitive';
    if (quotations > words.length * 0.05) tone = 'Narrative';

    // Vocabulary complexity
    let vocabularyLevel = 'Basic';
    if (avgWordLength > 5.5) vocabularyLevel = 'Intermediate';
    if (avgWordLength > 6.5) vocabularyLevel = 'Advanced';

    return {
        sentenceCount: sentences.length,
        wordCount: words.length,
        avgSentenceLength: avgSentenceLength.toFixed(2),
        avgWordLength: avgWordLength.toFixed(2),
        tone,
        vocabularyLevel,
        exclamationCount: exclamations,
        questionCount: questions,
        quotationCount: quotations,
    };
}

// Helper function to extract interesting sentences
function extractInterestingSentences(text, count = 5) {
    const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 20);

    // Score sentences by length and keyword presence
    const scored = sentences
        .map((sentence) => ({
            text: sentence.trim(),
            score:
                sentence.length * 0.5 +
                (sentence.match(/however|moreover|therefore|importantly|notably/gi) || []).length * 10 +
                (sentence.match(/[A-Z]/g) || []).length,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, count);

    return scored.map((s) => s.text);
}

// Helper function to extract vocabulary
function extractVocabulary(text) {
    const words = text.toLowerCase().match(/\b[a-z]+\b/g) || [];
    const vocabulary = new Map();

    words.forEach((word) => {
        if (word.length > 3) {
            // Skip short common words
            vocabulary.set(word, (vocabulary.get(word) || 0) + 1);
        }
    });

    // Sort by frequency
    const sorted = Array.from(vocabulary.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 50);

    return sorted;
}

// Helper function to extract article structure
function extractStructure($, text) {
    const structure = {
        headings: [],
        paragraphs: [],
        lists: [],
        quotes: [],
    };

    // Extract headings
    $('h1, h2, h3, h4, h5, h6').each((i, el) => {
        structure.headings.push({
            level: el.name,
            text: $(el).text().trim(),
        });
    });

    // Extract paragraphs
    $('article p, .post-content p').each((i, el) => {
        const text = $(el).text().trim();
        if (text.length > 50) {
            structure.paragraphs.push(text);
        }
    });

    // Extract lists
    $('ul, ol').each((i, el) => {
        const items = [];
        $(el)
            .find('li')
            .each((j, li) => {
                items.push($(li).text().trim());
            });
        if (items.length > 0) {
            structure.lists.push({
                type: el.name,
                items,
            });
        }
    });

    // Extract blockquotes
    $('blockquote').each((i, el) => {
        structure.quotes.push($(el).text().trim());
    });

    return structure;
}

// Helper function to extract author information
function extractAuthorInfo($, url) {
    const authorInfo = {
        name: $('[class*="author-name"], [data-author]').text() || 'Unknown',
        bio: $('[class*="author-bio"], .profile-bio').text() || '',
        avatar: $('[class*="avatar"] img').attr('src') || '',
        socialLinks: [],
        subscriberCount: 'N/A',
    };

    // Extract social links
    $('a[href*="twitter"], a[href*="linkedin"], a[href*="github"]').each((i, el) => {
        authorInfo.socialLinks.push($(el).attr('href'));
    });

    return authorInfo;
}

// Helper function to track engagement
function trackEngagement($) {
    const engagement = {
        likes: 0,
        comments: 0,
        shares: 0,
    };

    // Look for engagement metrics
    const likeText = $('[class*="like"]').text();
    if (likeText) {
        const match = likeText.match(/\d+/);
        if (match) engagement.likes = parseInt(match[0]);
    }

    const commentText = $('[class*="comment"]').text();
    if (commentText) {
        const match = commentText.match(/\d+/);
        if (match) engagement.comments = parseInt(match[0]);
    }

    const shareText = $('[class*="share"]').text();
    if (shareText) {
        const match = shareText.match(/\d+/);
        if (match) engagement.shares = parseInt(match[0]);
    }

    return engagement;
}

// Helper function to extract article content
function extractArticleContent($) {
    // Try common article selectors
    const selectors = [
        'article',
        '[class*="post-content"]',
        '[class*="article-content"]',
        'main > *',
        '.post-body',
        '.entry-content',
    ];

    for (const selector of selectors) {
        const content = $(selector).first();
        if (content.length && content.text().length > 100) {
            return content.text();
        }
    }

    // Fallback: get all paragraph text
    let text = '';
    $('p').each((i, el) => {
        text += $(el).text() + ' ';
    });

    return text;
}

// Helper function to extract article metadata
function extractArticleMetadata($, url) {
    const metadata = {
        articleUrl: url,
        title: $('meta[property="og:title"]').attr('content') || $('h1').first().text().trim(),
        description: $('meta[property="og:description"]').attr('content') || $('meta[name="description"]').attr('content') || '',
        publishDate: $('meta[property="article:published_time"]').attr('content') || $('time').first().attr('datetime') || new Date().toISOString(),
        author: $('[class*="author-name"]').text() || 'Unknown',
        newsletter: $('[class*="newsletter-name"]').text() || 'Unknown',
        category: $('[class*="category"], [class*="tag"]').first().text() || 'General',
        image: $('meta[property="og:image"]').attr('content') || '',
    };

    return metadata;
}

// Helper function to count days old
function daysOld(dateStr) {
    const date = new Date(dateStr);
    return Math.floor((Date.now() - date.getTime()) / (1000 * 60 * 60 * 24));
}

const crawler = new CheerioCrawler({
    proxyConfiguration,
    maxRequestsPerCrawl: maxArticlesToScrape * 2, // Allow buffer for filtering
    async requestHandler({ request, $, log }) {
        const url = request.loadedUrl;

        try {
            // Check if this is an article page
            const isArticle = url.includes('/p/') || $('article').length > 0;

            if (isArticle) {
                log.info(`Processing article: ${url}`);

                // Extract content
                let content = extractArticleContent($);
                const wordCount = content.split(/\s+/).length;

                // Check length requirements
                if (wordCount < minArticleLength || wordCount > maxArticleLength) {
                    log.debug(`Article length (${wordCount}) outside range`);
                    statistics.articlesFiltered++;
                    return;
                }

                // Check date range
                const metadata = extractArticleMetadata($, url);
                if (dateRange > 0 && daysOld(metadata.publishDate) > dateRange) {
                    log.debug(`Article too old (${daysOld(metadata.publishDate)} days)`);
                    statistics.articlesFiltered++;
                    return;
                }

                // Apply quality filter
                let readabilityScore = 0;
                if (qualityFilter) {
                    readabilityScore = calculateReadabilityScore(content);
                    // Filter out very basic or very complex texts
                    if (readabilityScore === 'Elementary' || readabilityScore === 'Graduate') {
                        log.debug(`Article readability (${readabilityScore}) filtered`);
                        statistics.articlesFiltered++;
                        return;
                    }
                }

                // Initialize article data
                const articleId = crypto
                    .createHash('md5')
                    .update(url + metadata.title)
                    .digest('hex')
                    .slice(0, 12);

                const articleData = {
                    articleId,
                    ...metadata,
                    wordCount,
                    readabilityScore,
                    content,
                };

                // Extract structure
                if (extractStructure) {
                    articleData.structure = extractStructure($, content);
                }

                // Analyze writing style
                if (analyzeWritingStyle) {
                    articleData.styleAnalysis = analyzeWritingStyle(content);
                }

                // Extract vocabulary
                if (extractVocabulary) {
                    const vocab = extractVocabulary(content);
                    articleData.vocabulary = vocab.slice(0, 25);
                    vocab.forEach(([word, count]) => {
                        vocabularyIndex.set(word, (vocabularyIndex.get(word) || 0) + count);
                    });
                }

                // Extract interesting sentences
                if (extractSentences) {
                    articleData.interestingSentences = extractInterestingSentences(content);
                }

                // Extract author info
                if (includeAuthorInfo) {
                    articleData.authorInfo = extractAuthorInfo($, url);

                    // Track authors
                    const authorName = metadata.author;
                    if (!authors.has(authorName)) {
                        authors.set(authorName, {
                            name: authorName,
                            newsletter: metadata.newsletter,
                            articles: [],
                            styleProfile: null,
                        });
                    }
                    authors.get(authorName).articles.push(articleId);
                }

                // Track engagement
                if (trackEngagement) {
                    articleData.engagement = trackEngagement($);
                }

                // Save to dataset
                await Dataset.pushData({
                    articleId,
                    title: metadata.title,
                    author: metadata.author,
                    newsletter: metadata.newsletter,
                    publishDate: metadata.publishDate,
                    wordCount,
                    readabilityScore,
                    category: metadata.category,
                    url: metadata.articleUrl,
                });

                // Save writing style profile
                if (analyzeWritingStyle) {
                    await Dataset.pushData({
                        type: 'style',
                        styleName: `${metadata.author} Style`,
                        author: metadata.author,
                        tone: articleData.styleAnalysis.tone,
                        complexity: articleData.styleAnalysis.vocabularyLevel,
                        sentenceLength: parseFloat(articleData.styleAnalysis.avgSentenceLength),
                        vocabulary: articleData.styleAnalysis.avgWordLength,
                    });
                }

                articles.push(articleData);
                statistics.articlesScraped++;
                statistics.totalWords += wordCount;

                log.info(`Saved article: ${metadata.title} (${wordCount} words)`);
            } else {
                // This is a browse/listing page, extract article links
                const articleLinks = [];
                $('a[href*="/p/"]').each((i, el) => {
                    const href = $(el).attr('href');
                    if (href && !articleLinks.includes(href)) {
                        articleLinks.push(href.startsWith('http') ? href : `https://substack.com${href}`);
                    }
                });

                log.info(`Found ${articleLinks.length} articles to scrape`);

                // Enqueue article pages
                for (const articleUrl of articleLinks.slice(0, 20)) {
                    if (articles.length < maxArticlesToScrape) {
                        await crawler.addRequests([{ url: articleUrl }]);
                    }
                }

                // Look for next page
                const nextPageLink = $('a:contains("Older")')
                    .last()
                    .attr('href');
                if (nextPageLink && articles.length < maxArticlesToScrape) {
                    const nextUrl = nextPageLink.startsWith('http')
                        ? nextPageLink
                        : `https://substack.com${nextPageLink}`;
                    await crawler.addRequests([{ url: nextUrl }]);
                }
            }
        } catch (error) {
            log.error(`Error processing page: ${error.message}`);
            statistics.errors++;
        }
    },

    errorHandler({ request, error, log }) {
        log.error(`Request failed: ${request.url}`, error);
        statistics.errors++;
    },
});

// Run the crawler
try {
    await crawler.run(startUrls);
} catch (error) {
    console.error('Crawler error:', error);
    statistics.errors++;
}

// Compile author profiles
const authorProfiles = Array.from(authors.values()).map((author) => {
    // Calculate average style metrics for author
    const authorArticles = articles.filter((a) => a.author === author.name);
    const avgStyleMetrics = {
        avgSentenceLength: 0,
        avgWordCount: 0,
        dominantTone: 'Neutral',
    };

    if (authorArticles.length > 0) {
        avgStyleMetrics.avgSentenceLength = (
            authorArticles.reduce((sum, a) => sum + parseFloat(a.styleAnalysis?.avgSentenceLength || 0), 0) /
            authorArticles.length
        ).toFixed(2);
        avgStyleMetrics.avgWordCount = Math.round(
            authorArticles.reduce((sum, a) => sum + a.wordCount, 0) / authorArticles.length
        );
        const tones = authorArticles.map((a) => a.styleAnalysis?.tone || 'Neutral');
        avgStyleMetrics.dominantTone = tones.sort((a, b) => tones.filter((v) => v === a).length - tones.filter((v) => v === b).length)[0];
    }

    return {
        authorId: crypto.createHash('md5').update(author.name).digest('hex').slice(0, 8),
        authorName: author.name,
        newsletter: author.newsletter,
        articlesCount: author.articles.length,
        avgWordCount: avgStyleMetrics.avgWordCount,
        styleProfile: avgStyleMetrics.dominantTone,
    };
});

// Save author profiles
for (const profile of authorProfiles) {
    await Dataset.pushData({
        type: 'author',
        ...profile,
    });
}

// Compile vocabulary index
const topVocabulary = Array.from(vocabularyIndex.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 100);

// Save comprehensive reports to KV Store
const kvStore = await KeyValueStore.open();

const styleAnalysisReport = {
    reportDate: new Date().toISOString(),
    summary: {
        articlesAnalyzed: statistics.articlesScraped,
        authorsIdentified: authors.size,
        totalWords: statistics.totalWords,
        averageWordsPerArticle:
            statistics.articlesScraped > 0 ? Math.round(statistics.totalWords / statistics.articlesScraped) : 0,
        articlesFiltered: statistics.articlesFiltered,
    },
    authorProfiles: authorProfiles.sort((a, b) => b.articlesCount - a.articlesCount).slice(0, 20),
    topWritingStyles: articles
        .filter((a) => a.styleAnalysis)
        .sort((a, b) => (b.styleAnalysis?.tone || '').localeCompare(a.styleAnalysis?.tone || ''))
        .slice(0, 15)
        .map((a) => ({
            author: a.author,
            title: a.title,
            tone: a.styleAnalysis?.tone,
            complexity: a.styleAnalysis?.vocabularyLevel,
            readability: a.readabilityScore,
        })),
    topVocabulary: topVocabulary.map(([word, count]) => ({
        word,
        frequency: count,
    })),
};

await kvStore.setValue('STYLE_ANALYSIS', JSON.stringify(styleAnalysisReport, null, 2));

// Export complete database
if (outputFormat === 'json') {
    const exportData = {
        exportDate: new Date().toISOString(),
        statistics: {
            articlesScraped: statistics.articlesScraped,
            authorsIdentified: authors.size,
            totalWords: statistics.totalWords,
            articlesFiltered: statistics.articlesFiltered,
        },
        articles: articles,
    };
    await kvStore.setValue('ARTICLES_DATABASE', JSON.stringify(exportData, null, 2));
}

await kvStore.setValue(
    'VOCABULARY_INDEX',
    JSON.stringify({
        date: new Date().toISOString(),
        topVocabulary,
    }),
    null,
    2
);

console.log('\n=== Substack Newsletter Aggregation Complete ===');
console.log(`Articles scraped: ${statistics.articlesScraped}`);
console.log(`Articles filtered: ${statistics.articlesFiltered}`);
console.log(`Total words collected: ${statistics.totalWords}`);
console.log(`Authors identified: ${authors.size}`);
console.log(`Average words per article: ${Math.round(statistics.totalWords / (statistics.articlesScraped || 1))}`);
console.log(`Errors: ${statistics.errors}`);

// Gracefully exit the Actor process
await Actor.exit();