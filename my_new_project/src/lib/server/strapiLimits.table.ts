// נוצר אוטומטית ע"י scripts/gen-strapi-limits.mjs — לא לערוך ידנית.
// שם האוסף (pluralName, כמו ב-/api/<שם>) → עמודות string ואורכן המרבי.
// ראו strapiLimits.ts.

export const STRAPI_STRING_COLUMNS: Record<string, Record<string, number>> = {
	"advertisement-orders": {
		"neighborhood_label": 255
	},
	"advertisements": {
		"color": 255,
		"cta": 255,
		"href": 255,
		"title": 255
	},
	"app-installs": {
		"device_id": 255,
		"site": 255,
		"user_agent": 255
	},
	"ch-activity-items": {
		"sourceUrl": 255,
		"videoUrl": 255
	},
	"ch-charter-signatures": {
		"birthDate": 255,
		"businessName": 255,
		"city": 255,
		"disqualifiedBy": 255,
		"email": 255,
		"idNumber": 255,
		"name": 255,
		"phone": 255,
		"role": 255
	},
	"ch-hearing-requests": {
		"amount": 255,
		"oppositeParty": 255,
		"requesterEmail": 255,
		"requesterName": 255,
		"requesterPhone": 255
	},
	"ch-hearings": {
		"hearingTime": 255,
		"zoomLink": 255
	},
	"ch-home-configs": {
		"homeVideoTitle": 255,
		"homeVideoUrl": 255
	},
	"ch-news-items": {
		"sourceUrl": 255
	},
	"ch-question-submissions": {
		"askerEmail": 255,
		"askerName": 255,
		"askerPhone": 255,
		"publishedQaSlug": 255,
		"topic": 255
	},
	"ch-rulings": {
		"caseRef": 255
	},
	"ch-text-overrides": {
		"key": 255
	},
	"charter-signatures": {
		"fullName": 255,
		"idNumber": 255
	},
	"cities": {
		"name": 255
	},
	"community-users": {
		"birth_date": 255,
		"business": 255,
		"city": 255,
		"external_id": 255,
		"family_status": 255,
		"gender": 255,
		"name": 255,
		"neighborhood": 255,
		"nickname": 255,
		"password_hash": 255,
		"phone": 255,
		"provider": 255
	},
	"concil-members": {
		"email": 255,
		"facebook": 255,
		"linkToLastAnnualReport": 255,
		"name": 255,
		"party": 255,
		"phone": 255,
		"role": 255,
		"whatsapp": 255
	},
	"coordinator-requests": {
		"decided_by": 255,
		"name": 255,
		"phone": 255,
		"user_id": 255
	},
	"cr-posts": {
		"category": 255,
		"locale2": 255,
		"sourceUrl": 255,
		"title": 255,
		"videourl": 255
	},
	"daily-sessions": {
		"sessionId": 255
	},
	"events": {
		"city": 255,
		"color": 255,
		"creator_id": 255,
		"icon": 255,
		"location": 255,
		"neighborhood": 255,
		"price_description": 255,
		"submitted_by_id": 255,
		"time": 255,
		"title": 255
	},
	"gatherings": {
		"city": 255,
		"color": 255,
		"creator_id": 255,
		"host_name": 255,
		"icon": 255,
		"location": 255,
		"neighborhood": 255,
		"time": 255,
		"title": 255
	},
	"idx-businesses": {
		"address": 255,
		"category": 255,
		"city": 255,
		"contact_name": 255,
		"email": 255,
		"external_id": 255,
		"facebook": 255,
		"instagram": 255,
		"name": 255,
		"neighborhood": 255,
		"phone": 255,
		"sales_area": 255,
		"source": 255,
		"subcategory": 255,
		"user_id": 255,
		"website": 255,
		"whatsapp": 255,
		"youtube": 255
	},
	"idx-reports": {
		"business_name": 255,
		"business_slug": 255,
		"reporter_contact": 255,
		"reporter_name": 255,
		"source": 255
	},
	"idx-reviews": {
		"author_city": 255,
		"author_name": 255,
		"business_slug": 255,
		"title": 255,
		"user_id": 255
	},
	"inquiries": {
		"title": 255
	},
	"items": {
		"address": 255,
		"category": 255,
		"city": 255,
		"color": 255,
		"contact": 255,
		"icon": 255,
		"neighborhood": 255,
		"phone": 255,
		"user_id": 255
	},
	"lost-found-requests": {
		"contact_phone": 255,
		"neighborhood": 255
	},
	"neighborhood-chats": {
		"city": 255,
		"neighborhood": 255,
		"opened_by": 255,
		"room_key": 255,
		"title": 45
	},
	"neighborhoods": {
		"city": 255,
		"decided_by": 255,
		"name": 255,
		"requester_name": 255,
		"requester_phone": 255,
		"user_id": 255
	},
	"news-ticker-items": {
		"locale2": 255,
		"text": 255
	},
	"partners": {
		"header": 255,
		"link": 255
	},
	"pg-campaigns": {
		"icon": 255,
		"image_url": 255,
		"join_link": 255,
		"join_link_diesel": 255,
		"new_badge_text": 255,
		"providers_line": 255,
		"title": 255
	},
	"pg-lead-journals": {
		"by": 255,
		"kind": 255,
		"lead_ref": 255
	},
	"pg-lead-providers": {
		"campaign_slug": 255,
		"company": 255,
		"email": 255,
		"name": 255
	},
	"pg-leads": {
		"address": 255,
		"campaign_slug": 255,
		"city": 255,
		"client_key": 255,
		"company": 255,
		"email": 255,
		"full_name": 255,
		"phone": 255,
		"ref": 255,
		"user_id": 255,
		"variant": 255
	},
	"pg-satisfaction-responses": {
		"campaign_slug": 255,
		"company": 255,
		"user_city": 255,
		"user_id": 255,
		"user_name": 255,
		"user_phone": 255
	},
	"pg-site-events": {
		"day": 255,
		"kind": 255,
		"slug": 255
	},
	"pg-submitted-ads": {
		"cta": 255,
		"gradient": 255,
		"submitted_by_email": 255,
		"submitted_by_id": 255,
		"submitted_by_name": 255,
		"title": 255
	},
	"pg-support-tickets": {
		"category": 255,
		"company": 255,
		"subject": 255,
		"user_email": 255,
		"user_id": 255,
		"user_name": 255,
		"user_phone": 255
	},
	"posts": {
		"category": 255,
		"sourceUrl": 255,
		"title": 255
	},
	"pr-items": {
		"address": 255,
		"category": 255,
		"city": 255,
		"color": 255,
		"contact": 255,
		"icon": 255,
		"neighborhood": 255,
		"phone": 255,
		"user_id": 255
	},
	"profiles": {
		"business": 255,
		"city": 255,
		"family_status": 255,
		"name": 255,
		"neighborhood": 255,
		"nickname": 255,
		"phone": 255,
		"user_id": 255
	},
	"push-subscriptions": {
		"user_agent": 255,
		"user_id": 255
	},
	"revenue-configs": {
		"hero_title": 255
	},
	"shop-deleted-records": {
		"seller_email": 255,
		"source": 255,
		"source_document_id": 255,
		"title": 255
	},
	"shop-orders": {
		"buyer_user_id": 255,
		"customer_address": 255,
		"customer_city": 255,
		"customer_email": 255,
		"customer_name": 255,
		"customer_phone": 255,
		"customer_zip": 255,
		"order_number": 255,
		"payment_method": 255
	},
	"shop-product-comments": {
		"author_avatar": 255,
		"author_name": 255
	},
	"shop-seller-products": {
		"category": 255,
		"charter_signer": 255,
		"contract_ip": 255,
		"contract_version": 255,
		"decided_by": 255,
		"emoji": 255,
		"link": 255,
		"name": 255,
		"neighborhoods": 255,
		"seller_address": 255,
		"seller_business": 255,
		"seller_email": 255,
		"seller_id_number": 255,
		"seller_name": 255,
		"seller_phone": 255,
		"seller_user_id": 255,
		"short_description": 255,
		"store_city": 255,
		"store_name": 255,
		"store_phone": 255,
		"store_website": 255,
		"store_whatsapp": 255
	},
	"shop-site-overrides": {
		"key": 255,
		"page": 255,
		"updated_by_email": 255
	},
	"shop-stores": {
		"contract_ip": 255,
		"contract_version": 255,
		"decided_by": 255,
		"seller_address": 255,
		"seller_email": 255,
		"seller_id_number": 255,
		"seller_name": 255,
		"seller_phone": 255,
		"seller_user_id": 255,
		"slug": 255,
		"store_city": 255,
		"store_name": 255,
		"store_phone": 255,
		"store_website": 255,
		"store_whatsapp": 255
	},
	"specialties": {
		"name": 255
	},
	"submitted-ads": {
		"company_name": 255,
		"cta": 255,
		"decided_by": 255,
		"gradient": 255,
		"submitted_by_email": 255,
		"submitted_by_id": 255,
		"submitted_by_name": 255,
		"title": 255
	},
	"users": {
		"address": 255,
		"app_role": 255,
		"birth_date": 255,
		"business": 255,
		"city": 255,
		"confirmationToken": 255,
		"external_id": 255,
		"family_status": 255,
		"gender": 255,
		"import_source": 255,
		"neighborhood": 255,
		"nickname": 255,
		"phone": 255,
		"provider": 255,
		"registered_site": 255,
		"resetPasswordToken": 255,
		"security_answer": 255,
		"security_answer_2": 255,
		"security_question": 255,
		"security_question_2": 255,
		"status": 255,
		"street": 255,
		"totp_secret": 255,
		"username": 255
	},
	"visit-stats": {
		"month": 255
	}
};
