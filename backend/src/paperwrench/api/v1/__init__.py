"""PaperWrench API v1.

Design rule: the frontend speaks *PaperWrench* vocabulary. Paperless query
syntax and ``custom_field_query`` JSON never leak into frontend code.
"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi import Depends

from paperwrench.api.deps import require_session
from paperwrench.api.v1 import ai_settings
from paperwrench.api.v1 import analytics
from paperwrench.api.v1 import assistants
from paperwrench.api.v1 import auth
from paperwrench.api.v1 import cleanup
from paperwrench.api.v1 import collections
from paperwrench.api.v1 import corrections
from paperwrench.api.v1 import documents
from paperwrench.api.v1 import duplicates
from paperwrench.api.v1 import expectations
from paperwrench.api.v1 import extraction
from paperwrench.api.v1 import filing
from paperwrench.api.v1 import filters
from paperwrench.api.v1 import hooks
from paperwrench.api.v1 import inspector
from paperwrench.api.v1 import jobs
from paperwrench.api.v1 import maintenance
from paperwrench.api.v1 import metadata
from paperwrench.api.v1 import notifications
from paperwrench.api.v1 import organization
from paperwrench.api.v1 import previews
from paperwrench.api.v1 import quality
from paperwrench.api.v1 import rules
from paperwrench.api.v1 import scans
from paperwrench.api.v1 import schedules
from paperwrench.api.v1 import schemas
from paperwrench.api.v1 import suggestions
from paperwrench.api.v1 import system
from paperwrench.api.v1 import transformations
from paperwrench.api.v1 import views

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(system.router)
api_router.include_router(hooks.router)
protected = APIRouter(dependencies=[Depends(require_session)])
protected.include_router(analytics.router)
protected.include_router(metadata.router)
protected.include_router(documents.router)
protected.include_router(cleanup.router)
protected.include_router(collections.router)
protected.include_router(filters.router)
protected.include_router(extraction.router)
protected.include_router(inspector.router)
protected.include_router(transformations.router)
protected.include_router(previews.router)
protected.include_router(jobs.router)
protected.include_router(corrections.router)
protected.include_router(ai_settings.router)
protected.include_router(suggestions.router)
protected.include_router(organization.router)
protected.include_router(filing.router)
protected.include_router(assistants.router)
protected.include_router(schemas.router)
protected.include_router(quality.router)
protected.include_router(scans.router)
protected.include_router(duplicates.router)
protected.include_router(expectations.router)
protected.include_router(views.router)
protected.include_router(maintenance.router)
protected.include_router(notifications.router)
protected.include_router(rules.router)
protected.include_router(schedules.router)
api_router.include_router(protected)

__all__ = ["api_router"]
